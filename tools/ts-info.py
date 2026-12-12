#!/usr/bin/env python3
"""Audio and video information for Init7 channels, read from the multicast PAT/PMT and the elementary streams.

Shows what the relay's /info lookup sees (language, purpose, codec per audio track, in PMT order) plus what it
ignores: video format and resolution, AC-3/MP2 frame headers, measured bitrates, teletext and DVB subtitles,
HbbTV, SCTE-35, encryption. Needs an Init7 connection with working IGMP. Python 3.9+, standard library only.

  python3 tools/ts-info.py "SRF 1"                 every channel whose name contains "SRF 1" (incl. FHD)
  python3 tools/ts-info.py 233.50.230.80:5000      one multicast group
  python3 tools/ts-info.py capture.ts              a saved MPEG-TS file
  python3 tools/ts-info.py --all                   all channels, one line each (--detail for full output)
  python3 tools/ts-info.py --list                  channel names and multicast addresses
  python3 tools/ts-info.py "SRF 1" --compare       also decode the audio tracks and compare them with track 1

Options: --seconds N (capture length, default 3), --jobs N (parallel captures, default 6), --json, --no-fhd,
--save DIR (keep the raw captures; never commit them). --compare needs ffmpeg on PATH, or afconvert (macOS).
"""

import argparse
import concurrent.futures
import json
import math
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import wave

M3U_URL = 'https://api.init7.net/tvchannels.m3u'
FHD_URL = 'https://www.init7.net/files/srg-fhd-mc.m3u'
JOIN_TIMEOUT = 10

# Mirrors src/service/relay-core.js so the "lang" and "purpose" shown here are what the app gets from /info.
VIDEO_TYPES = {0x01: 'MPEG-1', 0x02: 'MPEG-2', 0x10: 'MPEG-4', 0x1B: 'H.264', 0x24: 'HEVC'}
AUDIO_TYPES = {0x03: 'MP2', 0x04: 'MP2', 0x0F: 'AAC', 0x11: 'AAC', 0x81: 'AC-3', 0x87: 'E-AC-3'}
AC3_CHANNELS = ['mono', 'dual mono', 'stereo', 'stereo', '5.1', '5.1', None, None]
AC3_SERVICE = [None, 'music-effects', 'description', 'clear', None, None, None, None]
ISO639_AUDIO_TYPE = [None, None, 'clear', 'description']
SUPPLEMENTARY_EDITORIAL = {1: 'description', 2: 'clear', 3: 'spoken-subtitles'}  # 0x17-0x1f: user defined

PURPOSE_TEXT = {
    'description': 'Audio description',
    'clear': 'Clean audio',
    'spoken-subtitles': 'Spoken subtitles',
    'music-effects': 'Music & effects',
}
OTHER_TYPES = {
    0x05: 'private sections',
    0x06: 'PES private data',
    0x0B: 'DSM-CC U-N messages',
    0x0C: 'DSM-CC stream descriptors',
    0x0D: 'DSM-CC sections',
    0x15: 'ID3 metadata',
    0x86: 'SCTE-35',
}
TELETEXT_TYPES = {
    1: 'index',
    2: 'subtitles',
    3: 'info',
    4: 'schedule',
    5: 'subtitles (hearing impaired)',
}
SCTE35_COMMANDS = {
    0: 'splice_null',
    4: 'splice_schedule',
    5: 'splice_insert',
    6: 'time_signal',
    7: 'bandwidth_reservation',
    0xFF: 'private',
}
AIT_CONTROL = {1: 'autostart', 2: 'present', 3: 'destroy', 4: 'kill', 5: 'prefetch', 6: 'remote', 7: 'disabled'}
H264_PROFILES = {66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2'}
HEVC_PROFILES = {1: 'Main', 2: 'Main 10', 3: 'Main Still', 4: 'RExt'}
MPEG2_PROFILES = {1: 'HP', 2: 'SSP', 3: 'SNRP', 4: 'MP', 5: 'SP'}
MPEG2_LEVELS = {4: 'HL', 6: 'H-14', 8: 'ML', 10: 'LL'}
MPEG2_RATES = [None, 23.976, 24, 25, 29.97, 30, 50, 59.94, 60]


# ---------------------------------------------------------------- channels


def fetch(url):
    with urllib.request.urlopen(url, timeout=10) as r:
        return r.read().decode('utf-8', 'replace')


def lineup(fhd=True):
    out = []
    for url in [M3U_URL] + ([FHD_URL] if fhd else []):
        try:
            text = fetch(url)
        except Exception as e:  # noqa: BLE001
            print('warning: could not load %s (%s)' % (url, e), file=sys.stderr)
            continue
        name = None
        for line in text.splitlines():
            line = line.strip()
            if line.startswith('#EXTINF'):
                name = line[line.rfind(',') + 1 :].strip()
            elif name and re.match(r'^(udp|rtp)://', line):
                out.append({'name': name, 'addr': re.sub(r'^\w+://@?', '', line)})
                name = None
    return out


def select(queries, channels):
    picked = []
    for q in queries:
        if os.path.isfile(q):
            picked.append({'name': os.path.basename(q), 'file': q})
        elif re.match(r'^\d+\.\d+\.\d+\.\d+(:\d+)?$', q):
            addr = q if ':' in q else q + ':5000'
            known = [c for c in channels if c['addr'] == addr]
            picked.append(known[0] if known else {'name': addr, 'addr': addr})
        else:
            hits = [c for c in channels if q.lower() in c['name'].lower()]
            if not hits:
                print('no channel matches "%s" (try --list)' % q, file=sys.stderr)
            picked.extend(hits)
    seen, unique = set(), []
    for c in picked:
        key = c.get('file') or c['addr']
        if key not in seen:
            seen.add(key)
            unique.append(c)
    return unique


# ---------------------------------------------------------------- capture


def capture(addr, seconds):
    group, port = addr.split(':')
    port = int(port)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if hasattr(socket, 'SO_REUSEPORT'):
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
    try:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 8 << 20)
    except OSError:
        pass
    try:
        s.bind((group, port))  # only this group's datagrams (macOS, Linux)
    except OSError:
        s.bind(('', port))
    mreq = struct.pack('4s4s', socket.inet_aton(group), socket.inet_aton('0.0.0.0'))
    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    # A join can take several seconds (seen up to ~8 s when the group was left shortly before), so wait up to
    # JOIN_TIMEOUT for the first datagram and count `seconds` from there.
    s.settimeout(JOIN_TIMEOUT)
    buf = bytearray()
    start = None
    try:
        while start is None or time.time() - start < seconds:
            d = s.recv(65536)
            if start is None:
                start = time.time()
                s.settimeout(3)
            if d and d[0] != 0x47 and len(d) > 12 and d[0] >> 6 == 2:  # RTP
                d = d[12 + 4 * (d[0] & 0x0F) :]
            buf += d
    except socket.timeout:
        pass
    finally:
        try:
            s.setsockopt(socket.IPPROTO_IP, socket.IP_DROP_MEMBERSHIP, mreq)
        except OSError:
            pass
        s.close()
    return bytes(buf)


# ---------------------------------------------------------------- MPEG-TS


class Bits:
    def __init__(self, data):
        self.d = data
        self.p = 0

    def u(self, n):
        v = 0
        for _ in range(n):
            byte = self.d[self.p >> 3]
            v = (v << 1) | ((byte >> (7 - (self.p & 7))) & 1)
            self.p += 1
        return v

    def ue(self):
        z = 0
        while self.u(1) == 0:
            z += 1
            if z > 31:
                raise ValueError('bad exp-golomb')
        return (1 << z) - 1 + self.u(z)

    def se(self):
        k = self.ue()
        return (k + 1) // 2 if k & 1 else -(k // 2)


def unescape(nal):
    return re.sub(b'\x00\x00\x03', b'\x00\x00', nal)


def demux(ts):
    """Per-PID packet counts, PSI sections (first of each table version), PES payloads, PCR span."""
    counts, sections, partial, pes, pcrs, scrambled = {}, {}, {}, {}, [], set()
    psi_pids = {0}
    pes_pids = set()
    for i in range(ts.find(b'\x47'), len(ts) - 187, 188):
        if ts[i] != 0x47:
            continue
        pid = ((ts[i + 1] & 0x1F) << 8) | ts[i + 2]
        counts[pid] = counts.get(pid, 0) + 1
        if ts[i + 3] & 0xC0:
            scrambled.add(pid)
        o = i + 4
        if ts[i + 3] & 0x20:
            alen = ts[o]
            if alen and ts[o + 1] & 0x10 and alen >= 7:
                b = ts[o + 2 : o + 7]
                pcrs.append((b[0] << 25) | (b[1] << 17) | (b[2] << 9) | (b[3] << 1) | (b[4] >> 7))
            o += 1 + alen
        if not ts[i + 3] & 0x10 or o >= i + 188:
            continue
        payload = ts[o : i + 188]
        pusi = ts[i + 1] & 0x40
        if pid in psi_pids:
            if pusi:
                ptr = payload[0]
                if pid in partial:
                    partial[pid] += payload[1 : 1 + ptr]
                    _finish(pid, partial, sections)
                partial[pid] = bytearray(payload[1 + ptr :])
            elif pid in partial:
                partial[pid] += payload
            _finish(pid, partial, sections)
            if pid == 0 and 0 in sections:
                psi_pids.update(_pmt_pids(sections[0][0]))
            for pmt_pid in list(psi_pids - {0}):
                for sec in sections.get(pmt_pid, []):
                    if sec[0] == 0x02:
                        for es in _es_loop(sec):
                            if es['type'] in (0x05, 0x86, 0x0D):
                                psi_pids.add(es['pid'])
                            else:
                                pes_pids.add(es['pid'])
        elif pid in pes_pids:
            if pusi and payload[:3] == b'\x00\x00\x01' and len(payload) > 9:
                payload = payload[9 + payload[8] :]
                pes.setdefault(pid, bytearray())
            if pid in pes and len(pes[pid]) < 4_000_000:
                pes[pid] += payload
    span = (pcrs[-1] - pcrs[0]) / 90000 if len(pcrs) > 1 and pcrs[-1] > pcrs[0] else 0
    return counts, sections, pes, span, scrambled


def _finish(pid, partial, sections):
    buf = partial.get(pid)
    if buf is None:
        return
    while len(buf) >= 3 and buf[0] != 0xFF:
        n = 3 + (((buf[1] & 0x0F) << 8) | buf[2])
        if len(buf) < n:
            return
        sec = bytes(buf[:n])
        lst = sections.setdefault(pid, [])
        if len(lst) < 200:
            lst.append(sec)
        del buf[:n]
    if buf and buf[0] == 0xFF:
        del partial[pid]


def _pmt_pids(pat):
    out = set()
    end = len(pat) - 4
    for q in range(8, end - 3, 4):
        prog = (pat[q] << 8) | pat[q + 1]
        if prog:
            out.add(((pat[q + 2] & 0x1F) << 8) | pat[q + 3])
    return out


def _descriptors(buf):
    out, d = [], 0
    while d + 2 <= len(buf):
        tag, n = buf[d], buf[d + 1]
        if d + 2 + n > len(buf):
            break
        out.append((tag, bytes(buf[d + 2 : d + 2 + n])))
        d += 2 + n
    return out


def _es_loop(pmt):
    end = len(pmt) - 4
    q = 12 + (((pmt[10] & 0x0F) << 8) | pmt[11])
    out = []
    while q + 5 <= end:
        n = ((pmt[q + 3] & 0x0F) << 8) | pmt[q + 4]
        out.append(
            {
                'type': pmt[q],
                'pid': ((pmt[q + 1] & 0x1F) << 8) | pmt[q + 2],
                'desc': _descriptors(pmt[q + 5 : min(end, q + 5 + n)]),
            }
        )
        q += 5 + n
    return out


# ---------------------------------------------------------------- PMT interpretation


def interpret_audio(es):
    """Same rules as audioStreams() in relay-core.js; returns None for non-audio streams."""
    a = {'codec': AUDIO_TYPES.get(es['type']), 'lang': '', 'purpose': None, 'channels': None, 'iso639': []}
    supp_lang = ''
    for tag, b in es['desc']:
        if tag == 0x0A and len(b) >= 4:
            for k in range(0, len(b) - 3, 4):
                a['iso639'].append({'lang': b[k : k + 3].decode('latin1'), 'audio_type': b[k + 3]})
            if not a['lang']:
                a['lang'] = b[0:3].decode('latin1')
            t = ISO639_AUDIO_TYPE[b[3]] if b[3] < len(ISO639_AUDIO_TYPE) else None
            a['purpose'] = a['purpose'] or t
        elif tag in (0x6A, 0x7A) and len(b) >= 2 and b[0] & 0x80:
            a['codec'] = 'AC-3' if tag == 0x6A else 'E-AC-3'
            a['channels'] = AC3_CHANNELS[b[1] & 0x07]
            a['purpose'] = a['purpose'] or AC3_SERVICE[(b[1] >> 3) & 0x07]
        elif tag in (0x6A, 0x7A):
            a['codec'] = 'AC-3' if tag == 0x6A else 'E-AC-3'
        elif tag == 0x7C:
            a['codec'] = 'AAC'
        elif tag == 0x7F and len(b) >= 2 and b[0] == 0x06:
            a['supplementary'] = {'mix_type': b[1] >> 7, 'editorial': (b[1] >> 2) & 0x1F}
            a['purpose'] = SUPPLEMENTARY_EDITORIAL.get((b[1] >> 2) & 0x1F) or a['purpose']
            if b[1] & 0x01 and len(b) >= 5:
                supp_lang = b[2:5].decode('latin1')
                a['supplementary']['lang'] = supp_lang
    if supp_lang:
        a['lang'] = supp_lang
    return a if a['codec'] else None


def interpret_video(es):
    codec = VIDEO_TYPES.get(es['type'])
    if not codec:
        return None
    v = {'codec': codec}
    for tag, b in es['desc']:
        if tag == 0x28 and len(b) >= 3:
            v['profile'] = H264_PROFILES.get(b[0], str(b[0]))
            v['level'] = b[2] / 10
        elif tag == 0x38 and len(b) >= 13:
            v['profile'] = HEVC_PROFILES.get(b[0] & 0x1F, str(b[0] & 0x1F))
            v['tier'] = 'High' if b[0] & 0x20 else 'Main'
            v['level'] = b[12] / 30
            if len(b) >= 14:
                v['hdr_wcg_idc'] = b[13] & 0x03
    return v


def other_stream(es):
    o = {'kind': OTHER_TYPES.get(es['type'], 'stream type 0x%02x' % es['type'])}
    for tag, b in es['desc']:
        if tag == 0x56:
            o['kind'] = 'teletext'
            o['pages'] = [
                {
                    'lang': b[k : k + 3].decode('latin1'),
                    'type': TELETEXT_TYPES.get(b[k + 3] >> 3, str(b[k + 3] >> 3)),
                    'page': '%d%02x' % ((b[k + 3] & 7) or 8, b[k + 4]),
                }
                for k in range(0, len(b) - 4, 5)
            ]
        elif tag == 0x59:
            o['kind'] = 'DVB subtitles'
            o['subtitles'] = [
                {
                    'lang': b[k : k + 3].decode('latin1'),
                    'hearing_impaired': 0x20 <= b[k + 3] <= 0x25,
                    'type': '0x%02x' % b[k + 3],
                }
                for k in range(0, len(b) - 7, 8)
            ]
        elif tag == 0x45:
            o['kind'] = 'VBI data'
        elif tag == 0x6F:
            o['kind'] = 'HbbTV AIT' if len(b) >= 2 and (b[0] << 8 | b[1]) & 0x7FFF == 0x10 else 'AIT'
        elif tag == 0x66 and len(b) >= 2:
            dbid = (b[0] << 8) | b[1]
            o['kind'] = 'DSM-CC carousel' + (' (HbbTV)' if dbid == 0x0123 else ' (id 0x%04x)' % dbid)
    return o


def parse_ait(sec):
    apps = []
    try:
        clen = ((sec[8] & 0x0F) << 8) | sec[9]
        q = 10 + clen
        alen = ((sec[q] & 0x0F) << 8) | sec[q + 1]
        q += 2
        end = q + alen
        while q + 9 <= end:
            ctrl = sec[q + 6]
            dlen = ((sec[q + 7] & 0x0F) << 8) | sec[q + 8]
            base, path, name = '', '', ''
            for tag, b in _descriptors(sec[q + 9 : q + 9 + dlen]):
                if tag == 0x02 and len(b) >= 4 and (b[0] << 8 | b[1]) == 3:
                    base = b[4 : 4 + b[3]].decode('latin1')
                elif tag == 0x15:
                    path = b.decode('latin1')
                elif tag == 0x01 and len(b) >= 4:
                    name = b[4 : 4 + b[3]].decode('latin1')
            apps.append({'name': name, 'url': base + path, 'control': AIT_CONTROL.get(ctrl, str(ctrl))})
            q += 9 + dlen
    except IndexError:
        pass
    return apps


# ---------------------------------------------------------------- elementary streams


def sps_info(codec, es):
    """Resolution, scan and frame rate from the first sequence header / SPS."""
    try:
        if codec == 'MPEG-2':
            i = es.find(b'\x00\x00\x01\xb3')
            if i < 0:
                return {}
            b = es[i + 4 : i + 8]
            info = {'width': (b[0] << 4) | (b[1] >> 4), 'height': ((b[1] & 0x0F) << 8) | b[2]}
            rate = MPEG2_RATES[b[3] & 0x0F] if (b[3] & 0x0F) < len(MPEG2_RATES) else None
            j = es.find(b'\x00\x00\x01\xb5', i)
            if j > 0 and es[j + 4] >> 4 == 1:
                pl = ((es[j + 4] & 0x0F) << 4) | (es[j + 5] >> 4)
                info['profile'] = MPEG2_PROFILES.get((pl >> 4) & 7, '?')
                info['level'] = MPEG2_LEVELS.get(pl & 0x0F, '?')
                info['progressive'] = bool(es[j + 5] & 0x08)
            if rate:
                info['fps'] = rate
            return info
        vps_fps = None  # HEVC: the VPS comes before the SPS
        for m in re.finditer(b'\x00\x00\x01', es):
            k = m.end()
            if k + 4 >= len(es):
                break
            if codec == 'H.264' and es[k] & 0x1F == 7:
                return _h264_sps(unescape(es[k + 1 : k + 300]))
            if codec == 'HEVC' and (es[k] >> 1) & 0x3F == 32:
                try:
                    vps_fps = _hevc_vps_fps(unescape(es[k + 2 : k + 200]))
                except (IndexError, ValueError):
                    vps_fps = None
            if codec == 'HEVC' and (es[k] >> 1) & 0x3F == 33:
                info = _hevc_sps(unescape(es[k + 2 : k + 400]))
                if vps_fps:
                    info['fps'] = vps_fps
                return info
    except (IndexError, ValueError):
        pass
    return {}


def _h264_sps(d):
    r = Bits(d)
    profile = r.u(8)
    r.u(8)
    level = r.u(8)
    r.ue()
    chroma = 1
    if profile in (100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135):
        chroma = r.ue()
        if chroma == 3:
            r.u(1)
        r.ue()
        r.ue()
        r.u(1)
        if r.u(1):
            for n in range(8 if chroma != 3 else 12):
                if r.u(1):
                    last = nxt = 8
                    for _ in range(16 if n < 6 else 64):
                        if nxt:
                            nxt = (last + r.se() + 256) % 256
                        last = nxt or last
    r.ue()
    poc = r.ue()
    if poc == 0:
        r.ue()
    elif poc == 1:
        r.u(1)
        r.se()
        r.se()
        for _ in range(r.ue()):
            r.se()
    r.ue()
    r.u(1)
    w = (r.ue() + 1) * 16
    hmap = r.ue() + 1
    frame_mbs_only = r.u(1)
    if not frame_mbs_only:
        r.u(1)
    r.u(1)
    h = (2 - frame_mbs_only) * hmap * 16
    if r.u(1):
        cx = 2 if chroma in (1, 2) else 1
        cy = (2 if chroma == 1 else 1) * (2 - frame_mbs_only)
        left, right, top, bottom = r.ue(), r.ue(), r.ue(), r.ue()
        w -= (left + right) * cx
        h -= (top + bottom) * cy
    info = {
        'width': w,
        'height': h,
        'progressive': bool(frame_mbs_only),
        'profile': H264_PROFILES.get(profile, str(profile)),
        'level': level / 10,
    }
    if r.u(1):  # VUI
        if r.u(1) and r.u(8) == 255:
            r.u(32)
        if r.u(1):
            r.u(1)
        if r.u(1):
            r.u(4)
            if r.u(1):
                r.u(24)
        if r.u(1):
            r.ue()
            r.ue()
        if r.u(1):
            units, scale = r.u(32), r.u(32)
            if units:
                info['fps'] = round(scale / (2 * units), 3)
    return info


def _hevc_profile(r, sub):
    """profile_tier_level(1, sub): tier, profile, source flags (scan), level."""
    r.u(2)
    tier = r.u(1)
    profile = r.u(5)
    r.u(32)
    prog, inter = r.u(1), r.u(1)
    r.u(46)
    level = r.u(8)
    flags = [(r.u(1), r.u(1)) for _ in range(sub)]
    if sub:
        for _ in range(sub, 8):
            r.u(2)
    for p, lv in flags:
        if p:
            r.u(88)
        if lv:
            r.u(8)
    # 1/0 progressive, 0/1 interlaced as stated; 0/0 unknown and 1/1 per picture: no scan.
    progressive = True if prog and not inter else False if inter and not prog else None
    return tier, profile, progressive, level


def _hevc_vps_fps(d):
    """Frame rate from the VPS's optional timing info, or None."""
    r = Bits(d)
    sub = (d[1] >> 1) & 7
    r.u(32)
    _hevc_profile(r, sub)
    ordering = r.u(1)
    for _ in range(0 if ordering else sub, sub + 1):
        r.ue()
        r.ue()
        r.ue()
    max_layer_id = r.u(6)
    for _ in range(r.ue()):
        r.u(max_layer_id + 1)
    if not r.u(1):
        return None
    units, scale = r.u(32), r.u(32)
    return round(scale / units, 3) if units else None


def _hevc_sps(d):
    r = Bits(d)
    r.u(4)
    sub = r.u(3)
    r.u(1)
    tier, profile, progressive, level = _hevc_profile(r, sub)
    r.ue()
    chroma = r.ue()
    if chroma == 3:
        r.u(1)
    w, h = r.ue(), r.ue()
    if r.u(1):
        sx = 2 if chroma in (1, 2) else 1
        sy = 2 if chroma == 1 else 1
        left, right, top, bottom = r.ue(), r.ue(), r.ue(), r.ue()
        w -= (left + right) * sx
        h -= (top + bottom) * sy
    depth = r.ue() + 8
    return {
        'width': w,
        'height': h,
        'bit_depth': depth,
        'progressive': progressive,
        'profile': HEVC_PROFILES.get(profile, str(profile)),
        'tier': 'High' if tier else 'Main',
        'level': level / 30,
    }


AC3_RATES = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640]
MP2_RATES = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384]
MP2_MODES = ['stereo', 'joint stereo', 'dual mono', 'mono']
AAC_CHANNELS = [None, 'mono', 'stereo', '3.0', '4.0', '5.0', '5.1', '7.1']


def _layout(acmod, lfe):
    if acmod == 0:
        return 'dual mono'
    front = [1, 1, 2, 3, 2, 3, 2, 3][acmod]
    surround = [0, 0, 0, 0, 1, 1, 2, 2][acmod]
    return '%d.%d' % (front + surround, lfe)


def frame_info(codec, es):
    """Header of the first audio frame: channel layout, nominal bitrate, sample rate."""
    try:
        if codec in ('AC-3', 'E-AC-3'):
            i = es.find(b'\x0b\x77')
            while 0 <= i < len(es) - 8:
                bsid = es[i + 5] >> 3
                if bsid <= 10:
                    fscod, frm = es[i + 4] >> 6, es[i + 4] & 0x3F
                    if fscod < 3 and frm < 38:
                        r = Bits(es[i + 6 : i + 8])
                        acmod = r.u(3)
                        if acmod & 1 and acmod != 1:
                            r.u(2)
                        if acmod & 4:
                            r.u(2)
                        if acmod == 2:
                            r.u(2)
                        return {
                            'format': 'AC-3',
                            'layout': _layout(acmod, r.u(1)),
                            'kbps': AC3_RATES[frm >> 1],
                            'hz': [48000, 44100, 32000][fscod],
                            'bsmod': es[i + 5] & 7,
                        }
                elif bsid <= 16:
                    b = es[i + 4]
                    acmod, lfe = (b >> 1) & 7, b & 1
                    frmsiz = (((es[i + 2] & 7) << 8) | es[i + 3]) + 1
                    fscod = b >> 6
                    blocks = [1, 2, 3, 6][(b >> 4) & 3] if fscod != 3 else 6
                    hz = [48000, 44100, 32000][fscod] if fscod != 3 else [24000, 22050, 16000, 0][(b >> 4) & 3]
                    if hz:  # else not a frame header: search on, as the relay does
                        kbps = round(frmsiz * 2 * 8 * hz / (blocks * 256) / 1000)
                        return {'format': 'E-AC-3', 'layout': _layout(acmod, lfe), 'kbps': kbps, 'hz': hz}
                i = es.find(b'\x0b\x77', i + 1)
        elif codec == 'MP2':
            for i in range(min(len(es) - 4, 20000)):
                # MPEG-1 or MPEG-2 only (version 01 is reserved, MPEG-2.5 has no Layer II), Layer II
                if es[i] == 0xFF and es[i + 1] & 0xF0 == 0xF0 and (es[i + 1] >> 1) & 3 == 2:
                    br, sr = es[i + 2] >> 4, (es[i + 2] >> 2) & 3
                    if 0 < br < 15 and sr < 3:
                        mpeg1 = es[i + 1] & 0x08
                        hz = [44100, 48000, 32000][sr] // (1 if mpeg1 else 2)
                        kbps = MP2_RATES[br] if mpeg1 else [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160][br]
                        return {'format': 'MP2', 'layout': MP2_MODES[es[i + 3] >> 6], 'kbps': kbps, 'hz': hz}
        elif codec == 'AAC':
            for i in range(min(len(es) - 7, 20000)):
                if es[i] == 0xFF and es[i + 1] & 0xF6 == 0xF0:
                    sr = (es[i + 2] >> 2) & 0x0F
                    ch = ((es[i + 2] & 1) << 2) | (es[i + 3] >> 6)
                    rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000]
                    if sr < len(rates):
                        return {'format': 'AAC (ADTS)', 'layout': AAC_CHANNELS[ch] if ch < 8 else None, 'hz': rates[sr]}
            if es[:3] and (es[0] << 3 | es[1] >> 5) == 0x2B7:
                return {'format': 'AAC (LATM)'}
    except (IndexError, ValueError):
        pass
    return {}


# ---------------------------------------------------------------- audio comparison


def decoder():
    if shutil.which('ffmpeg'):
        return 'ffmpeg'
    if shutil.which('afconvert'):
        return 'afconvert'
    return None


def decode(codec, data, tool, tmp):
    ext = {'AC-3': 'ac3', 'E-AC-3': 'ec3', 'MP2': 'mp2', 'AAC': 'aac'}.get(codec)
    if not ext:
        return None
    src = os.path.join(tmp, 'in.' + ext)
    dst = os.path.join(tmp, 'out.wav')
    with open(src, 'wb') as f:
        f.write(data)
    if tool == 'ffmpeg':
        cmd = ['ffmpeg', '-v', 'error', '-y', '-i', src, '-ac', '1', '-ar', '8000', dst]
    else:
        cmd = ['afconvert', '-f', 'WAVE', '-d', 'LEI16@8000', '-c', '1', src, dst]
    if subprocess.run(cmd, capture_output=True).returncode or not os.path.exists(dst):
        return None
    with wave.open(dst) as w:
        raw = w.readframes(w.getnframes())
    os.remove(dst)
    return struct.unpack('<%dh' % (len(raw) // 2), raw)


def envelope(samples, hop=40):  # 5 ms at 8 kHz
    return [math.sqrt(sum(v * v for v in samples[i : i + hop]) / hop) for i in range(0, len(samples) - hop, hop)]


def correlate(a, b):
    n = min(len(a), len(b))
    if n < 10:
        return 0.0
    a, b = a[:n], b[:n]
    ma, mb = sum(a) / n, sum(b) / n
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    den = math.sqrt(sum((x - ma) ** 2 for x in a) * sum((y - mb) ** 2 for y in b))
    return num / den if den else 0.0


def compare_audio(result, pes):
    tool = decoder()
    if not tool:
        return 'no decoder (install ffmpeg, or use macOS for afconvert)'
    envs = []
    with tempfile.TemporaryDirectory() as tmp:
        for t in result['audio']:
            data = bytes(pes.get(t['pid'], b''))
            s = decode(t['codec'], data, tool, tmp) if data else None
            envs.append(envelope(s) if s else None)
    rms = [(sum(e) / len(e) if e else None) for e in envs]
    for k, t in enumerate(result['audio']):
        e = envs[k]
        if e is None:
            t['compare'] = 'could not decode'
        elif rms[k] < 20:
            t['compare'] = 'silent'
        elif k == 0 or envs[0] is None:
            continue
        else:
            best = max(
                (correlate(e[max(0, L) :], envs[0][max(0, -L) :]), L) for L in range(-100, 101, 2)
            )  # ±500 ms
            c, lag = best
            verdict = 'same audio as track 1' if c >= 0.95 else 'similar to track 1' if c >= 0.7 else 'different'
            t['compare'] = '%s (r=%.2f, lag %d ms)' % (verdict, c, lag * 5)
    return None


# ---------------------------------------------------------------- analysis


def analyse(ch, seconds, compare, save):
    if 'file' in ch:
        with open(ch['file'], 'rb') as f:
            ts = f.read()
    else:
        ts = capture(ch['addr'], max(seconds, 6 if compare else 0))
        if save and ts:
            os.makedirs(save, exist_ok=True)
            with open(os.path.join(save, ch['addr'].replace(':', '_') + '.ts'), 'wb') as f:
                f.write(ts)
    res = {'name': ch['name'], 'addr': ch.get('addr'), 'bytes': len(ts)}
    if not ts:
        res['error'] = 'no data within %d s (not on Init7, IGMP blocked, or channel off air)' % JOIN_TIMEOUT
        return res
    counts, sections, pes, span, scrambled = demux(ts)
    if 0 not in sections:
        res['error'] = 'no PAT in %d bytes' % len(ts)
        return res
    pat = sections[0][0]
    pmt_pid = min(_pmt_pids(pat)) if _pmt_pids(pat) else None
    pmts = [s for s in sections.get(pmt_pid, []) if s[0] == 0x02]
    if not pmts:
        pids = ', '.join(str(p) for p in sorted(counts))
        empty = not set(counts) - {0, 1, 16, 17, 18, 20, 8191}
        res['error'] = 'no PMT in %d bytes (PIDs %s)%s' % (len(ts), pids, ' - only tables and padding, channel off air?' if empty else '')
        return res
    pmt = pmts[-1]
    mbps = lambda pid: round(counts.get(pid, 0) * 188 * 8 / span / 1e6, 3) if span else None  # noqa: E731
    res.update(
        {
            'seconds': round(span, 2),
            'total_mbps': round(len(ts) * 8 / span / 1e6, 2) if span else None,
            'program': (pmt[3] << 8) | pmt[4],
            'pmt_pid': pmt_pid,
            'pmt_versions': sorted({(s[5] >> 1) & 0x1F for s in pmts}),
            'pcr_pid': ((pmt[8] & 0x1F) << 8) | pmt[9],
            'video': None,
            'audio': [],
            'other': [],
        }
    )
    pinfo = _descriptors(pmt[12 : 12 + (((pmt[10] & 0x0F) << 8) | pmt[11])])
    res['program_descriptors'] = ['0x%02x %s' % (t, b.hex()) for t, b in pinfo]
    if any(t == 0x09 for t, _ in pinfo) or scrambled:
        res['encrypted'] = True
    for es in _es_loop(pmt):
        pid = es['pid']
        maxrate = next(
            (round((((b[0] & 0x3F) << 16) | (b[1] << 8) | b[2]) * 50 * 8 / 1e6, 2) for t, b in es['desc'] if t == 0x0E),
            None,
        )
        v = interpret_video(es)
        a = None if v else interpret_audio(es)
        if v and res['video'] is None:
            v.update({k: x for k, x in sps_info(v['codec'], bytes(pes.get(pid, b''))[:2_000_000]).items() if x is not None})
            v.update({'pid': pid, 'mbps': mbps(pid), 'max_mbps': maxrate})
            res['video'] = v
        elif a:
            a.update({'pid': pid, 'mbps': mbps(pid), 'frame': frame_info(a['codec'], bytes(pes.get(pid, b''))[:200000])})
            res['audio'].append(a)
        else:
            o = other_stream(es)
            o.update({'pid': pid, 'mbps': mbps(pid)})
            secs = sections.get(pid, [])
            if es['type'] == 0x86 or o['kind'] == 'SCTE-35':
                o['kind'] = 'SCTE-35'
                cmds = {}
                for s in secs:
                    if s[0] == 0xFC and len(s) > 13:
                        name = SCTE35_COMMANDS.get(s[13], '0x%02x' % s[13])
                        cmds[name] = cmds.get(name, 0) + 1
                o['commands'] = cmds
            elif 'AIT' in o['kind']:
                o['apps'] = parse_ait(secs[0]) if secs else []
            res['other'].append(o)
    if compare and res['audio']:
        err = compare_audio(res, pes)
        if err:
            res['compare_error'] = err
    return res


# ---------------------------------------------------------------- output


def video_text(v):
    if not v:
        return 'no video'
    s = v['codec']
    if v.get('profile'):
        s += ' %s' % v['profile']
        if v.get('tier') == 'High':
            s += ' (High tier)'
        if v.get('level'):
            s += ' @%s' % (('%.1f' % v['level']).rstrip('0').rstrip('.') if isinstance(v['level'], float) else v['level'])
    if v.get('width'):
        scan = {True: 'p', False: 'i'}.get(v.get('progressive'), '')  # '' = scan not signalled
        fps = v.get('fps')
        if fps and scan == 'i':
            fps *= 2  # fields per second, as in "1080i50"
        s += '  %dx%d%s%s' % (v['width'], v['height'], scan, ('%g' % fps) if fps else '')
    if v.get('bit_depth', 8) != 8:
        s += ' %d-bit' % v['bit_depth']
    return s


def audio_text(a):
    f = a.get('frame') or {}
    codec = f.get('format', a['codec'])
    layout = f.get('layout') or a.get('channels') or ''
    s = '%-6s %-9s' % (codec, layout)
    pmt_ch = a.get('channels')
    same = {'mono': '1.0', 'stereo': '2.0', 'dual mono': 'dual mono', '5.1': '5.1'}
    if pmt_ch and f.get('layout') and same.get(pmt_ch) != f['layout'] and pmt_ch != f['layout']:
        s += ' (PMT says %s, the app shows that)' % pmt_ch
    if f.get('kbps'):
        s += ' %4d kbit/s' % f['kbps']
    lang = a['lang'] or '---'
    s += '   lang %s' % lang
    raw = ','.join(x['lang'] for x in a['iso639'])
    if raw and raw != a['lang']:
        s += ' (ISO 639: %s)' % raw
    if a['purpose']:
        s += '   %s' % PURPOSE_TEXT.get(a['purpose'], a['purpose'])
    return s


def other_text(o):
    s = o['kind']
    if o.get('pages'):
        s += ': ' + ', '.join('%s %s p%s' % (p['lang'], p['type'], p['page']) for p in o['pages'])
    if o.get('subtitles'):
        s += ': ' + ', '.join(x['lang'] + (' (HoH)' if x['hearing_impaired'] else '') for x in o['subtitles'])
    if o.get('apps'):
        s += ': ' + ', '.join('%s %s' % (x['url'] or x['name'], '(%s)' % x['control']) for x in o['apps'])
    if 'commands' in o:
        s += ': ' + (', '.join('%s x%d' % kv for kv in o['commands'].items()) or 'no sections seen')
    return s


def rate(x, maxrate=None):
    if x is None:
        return ''
    s = '%6.2f Mbit/s' % x
    if maxrate:
        s += ' (max %g)' % maxrate
    return s


def print_detail(r):
    head = r['name'] + ('  udp://' + r['addr'] if r.get('addr') else '')
    print(head)
    if r.get('error'):
        print('  ERROR: ' + r['error'])
        print()
        return
    print(
        '  program %d, PMT PID %d v%s, PCR PID %d, %.1f s captured, %.2f Mbit/s total%s'
        % (
            r['program'],
            r['pmt_pid'],
            '/'.join(map(str, r['pmt_versions'])),
            r['pcr_pid'],
            r['seconds'],
            r['total_mbps'] or 0,
            ', ENCRYPTED' if r.get('encrypted') else '',
        )
    )
    v = r['video']
    if v:
        print('  Video     PID %-5d %-48s %s' % (v['pid'], video_text(v), rate(v['mbps'], v.get('max_mbps'))))
    for n, a in enumerate(r['audio'], 1):
        print('  Audio %-3d PID %-5d %-70s %s' % (n, a['pid'], audio_text(a), rate(a['mbps'])))
        if a.get('compare'):
            print('                      -> %s' % a['compare'])
    for o in r['other']:
        print('  Other     PID %-5d %-70s %s' % (o['pid'], other_text(o), rate(o['mbps'])))
    if r.get('program_descriptors'):
        print('  Program descriptors: ' + ', '.join(r['program_descriptors']))
    if r.get('compare_error'):
        print('  Compare: ' + r['compare_error'])
    print()


def short_audio(a):
    f = a.get('frame') or {}
    s = '%s %s %s' % (a['lang'] or '---', f.get('format', a['codec']), f.get('layout') or a.get('channels') or '')
    if a['purpose']:
        s += ' [%s]' % {'description': 'AD', 'clear': 'clean', 'spoken-subtitles': 'spoken subs'}.get(a['purpose'], a['purpose'])
    if a.get('compare', '').startswith('same'):
        s += ' =1'
    return s.replace('  ', ' ').strip()


def print_line(r):
    name = r['name'][:24]
    if r.get('error'):
        print('%-24s %-21s ERROR: %s' % (name, r.get('addr') or '', r['error']))
        return
    v = r['video']
    vt = ''
    if v:
        vt = v['codec']
        if v.get('width'):
            scan = {True: 'p', False: 'i'}.get(v.get('progressive'), '')  # '' = scan not signalled
            vt += ' %dx%d%s' % (v['width'], v['height'], scan)
    extras = []
    for o in r['other']:
        if o.get('pages'):
            subs = [p['page'] for p in o['pages'] if 'subtitles' in p['type']]
            extras.append('TXT' + (' sub ' + '/'.join(subs) if subs else ''))
        elif o.get('subtitles'):
            extras.append('DVBSUB ' + '/'.join(x['lang'] for x in o['subtitles']))
        elif 'AIT' in o['kind']:
            extras.append('HbbTV')
        elif o['kind'] == 'SCTE-35':
            extras.append('SCTE35')
    if r.get('encrypted'):
        extras.append('ENCRYPTED')
    print(
        '%-24s %-21s %-22s | %s | %s'
        % (name, r.get('addr') or '', vt, ', '.join(short_audio(a) for a in r['audio']) or 'no audio', ' '.join(extras))
    )


def main():
    ap = argparse.ArgumentParser(
        description='Audio/video info of Init7 channels from the multicast PMT and streams.',
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split('\n\n', 1)[1],
    )
    ap.add_argument('channels', nargs='*', help='name (substring), multicast group[:port] or .ts file')
    ap.add_argument('--all', action='store_true', help='every channel in the lineup')
    ap.add_argument('--list', action='store_true', help='list channels and exit')
    ap.add_argument('--seconds', type=float, default=3, help='capture length per channel (default 3)')
    ap.add_argument('--jobs', type=int, default=6, help='parallel captures with --all (default 6)')
    ap.add_argument('--compare', action='store_true', help='decode audio tracks and compare them with track 1')
    ap.add_argument('--detail', action='store_true', help='full output with --all')
    ap.add_argument('--json', action='store_true', help='JSON output')
    ap.add_argument('--no-fhd', action='store_true', help='leave out the SRG Full HD multicast channels')
    ap.add_argument('--save', metavar='DIR', help='keep raw captures in DIR (do not commit them)')
    args = ap.parse_args()

    needs_lineup = args.all or args.list or any(not os.path.isfile(q) for q in args.channels)
    channels = lineup(not args.no_fhd) if needs_lineup else []
    if args.list:
        for c in channels:
            print('%-21s %s' % (c['addr'], c['name']))
        return
    targets = channels if args.all else select(args.channels, channels)
    if not targets:
        ap.print_usage()
        sys.exit(1)

    compact = args.all and not args.detail and not args.json
    out = print_line if compact else print_detail
    results = [None] * len(targets)
    progress = sys.stderr.isatty() and len(targets) > 1

    def run(k):
        try:
            return analyse(targets[k], args.seconds, args.compare, args.save)
        except Exception as e:  # noqa: BLE001
            return {'name': targets[k]['name'], 'addr': targets[k].get('addr'), 'error': repr(e)}

    def report(done, total, label):
        if progress:
            sys.stderr.write('\r%s %d/%d ' % (label, done, total))
            sys.stderr.flush()

    # Parallel joins sometimes get no data at all (seen on a home network with ~50 of 250 channels at 8 jobs),
    # while the same groups work one at a time. So: a parallel pass, then the no-data ones again, sequentially.
    jobs = max(1, args.jobs) if len(targets) > 1 else 1
    with concurrent.futures.ThreadPoolExecutor(jobs) as pool:
        futures = {pool.submit(run, k): k for k in range(len(targets))}
        for n, fut in enumerate(concurrent.futures.as_completed(futures), 1):
            results[futures[fut]] = fut.result()
            report(n, len(targets), 'captured')
    retry = [k for k, r in enumerate(results) if 'file' not in targets[k] and r.get('error', '').startswith('no data')]
    if jobs > 1 and retry:
        if progress:
            sys.stderr.write('\n')
        for n, k in enumerate(retry, 1):
            report(n, len(retry), 'no data, retrying one at a time')
            results[k] = run(k)
    if progress:
        sys.stderr.write('\n')
    if not args.json:
        for r in results:
            out(r)
    else:
        json.dump(results, sys.stdout, indent=2, ensure_ascii=False)
        print()


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
