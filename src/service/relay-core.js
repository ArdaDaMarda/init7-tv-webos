// Pure helpers of the relay, kept free of webOS APIs so they can be unit-tested with Node.

// Init7 sends raw MPEG-TS in UDP; strip an RTP header if a stream ever carries one.
function payload(buf) {
  if (buf[0] === 0x47) return buf;
  if ((buf[0] & 0xc0) === 0x80) return buf.subarray(12 + (buf[0] & 0x0f) * 4);
  return buf;
}

// Whether `ts` (whole 188-byte packets) has a packet on one of `pids` (a Set). The relay uses it to tell a channel that
// sends only tables and filler from one that sends picture or sound.
function carriesPids(ts, pids) {
  for (let i = 0; i + 188 <= ts.length; i += 188) {
    if (ts[i] === 0x47 && pids.has(((ts[i + 1] & 0x1f) << 8) | ts[i + 2])) return true;
  }
  return false;
}

// "/udp/233.50.230.26:5000" -> { group: '233.50.230.26', port: 5000 }, otherwise null.
// The same address format is used by "/info/<group>:<port>".
function parseUdpPath(url, prefix = 'udp') {
  const m = new RegExp('^/' + prefix + '/(\\d{1,3}(?:\\.\\d{1,3}){3}):(\\d{1,5})(?:[/?]|$)').exec(url || '');
  if (!m) return null;
  // Only IPv4 multicast groups (224.0.0.0 - 239.255.255.255), so the relay can't be pointed at a
  // unicast or broadcast address.
  const octets = m[1].split('.').map(Number);
  if (octets[0] < 224 || octets[0] > 239 || octets.some((o) => o > 255)) return null;
  const port = Number(m[2]);
  return port > 0 && port < 65536 ? { group: m[1], port } : null;
}

// Init7's HLS comes from *.init7.net over HTTPS (playlists from the API hosts, segments from
// *.cache.tv.init7.net). Nothing else is fetched, so the relay can't be used to reach other hosts.
function allowedHlsUrl(url) {
  const m = /^https:\/\/([a-z0-9.-]+)(?::443)?(?:[/?#]|$)/i.exec(url || '');
  return !!m && /(^|\.)init7\.net$/i.test(m[1]);
}

// Query parameters of "/<path>?a=1&b=2" as raw (still encoded) strings, or null if the path differs.
function queryOf(reqUrl, path) {
  const prefix = '/' + path + '?';
  if (String(reqUrl || '').indexOf(prefix) !== 0) return null;
  const params = {};
  for (const part of reqUrl.slice(prefix.length).split('&')) {
    const eq = part.indexOf('=');
    if (eq > 0) params[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return params;
}

// The decoded `url` parameter if it is an allowed Init7 HLS URL, otherwise null.
function hlsUrlParam(params) {
  let url;
  try {
    url = decodeURIComponent(params.url || '');
  } catch (e) {
    return null;
  }
  return allowedHlsUrl(url) ? url : null;
}

// "/hls?track=<n>&url=<encoded playlist URL>" -> { url, track }, otherwise null. `track` is the index of
// the audio track to keep, in PMT order (0 = all tracks, unfiltered).
function parseHlsPath(reqUrl) {
  const params = queryOf(reqUrl, 'hls');
  if (!params) return null;
  const url = hlsUrlParam(params);
  const track = params.track === undefined ? '0' : params.track;
  if (!url || !/^\d{1,2}$/.test(track)) return null;
  return { url, track: Number(track) };
}

// "/hlsinfo?url=<encoded playlist URL>" -> { url }, otherwise null. The same for "/hlsmeasure?url=".
function parseHlsInfoPath(reqUrl, path = 'hlsinfo') {
  const params = queryOf(reqUrl, path);
  const url = params && hlsUrlParam(params);
  return url ? { url } : null;
}

// Absolute segment URLs of a media playlist, oldest first. Segments on other hosts are left out.
function parsePlaylist(text, baseUrl) {
  const { URL } = require('url');
  const out = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    try {
      const url = new URL(line, baseUrl).href;
      if (allowedHlsUrl(url)) out.push(url);
    } catch (e) {
      // not a URL
    }
  }
  return out;
}

// Segments remembered after they left the playlist (which lists 6): ~3 min.
const SEEN_SEGMENTS = 30;

// Which segments of a freshly loaded playlist to send. `seen` holds the URLs already handled, oldest first, and
// is updated; the first call (`seen` empty) starts with the newest `startCount` segments.
function newSegments(urls, seen, startCount) {
  if (!seen.size) urls.slice(0, Math.max(0, urls.length - startCount)).forEach((u) => seen.add(u));
  const todo = urls.filter((u) => !seen.has(u));
  todo.forEach((u) => seen.add(u));
  // Forget only the oldest, so the set stays small over days but an outdated playlist doesn't bring back a
  // segment that was already sent.
  for (const u of Array.from(seen)) {
    if (seen.size <= SEEN_SEGMENTS) break;
    if (!urls.includes(u)) seen.delete(u);
  }
  return todo;
}

const VIDEO_STREAM_TYPES = { 0x01: 'MPEG-1', 0x02: 'MPEG-2', 0x10: 'MPEG-4', 0x1b: 'H.264', 0x24: 'HEVC' };
const AUDIO_STREAM_TYPES = { 0x03: 'MP2', 0x04: 'MP2', 0x0f: 'AAC', 0x11: 'AAC', 0x81: 'AC-3', 0x87: 'E-AC-3' };
const AC3_CHANNELS = ['mono', 'dual mono', 'stereo', 'stereo', '5.1', '5.1', null, null];
const AC3_SERVICE = [null, 'music-effects', 'description', 'clear', null, null, null, null];
const ISO639_AUDIO_TYPE = [null, null, 'clear', 'description'];
// DVB supplementary_audio_descriptor editorial_classification (EN 300 468). 0x17 - 0x1f are user defined and
// have no meaning here: they are not guessed.
const SUPPLEMENTARY_EDITORIAL = { 1: 'description', 2: 'clear', 3: 'spoken-subtitles' };

// Payload of the TS packet at offset i (after header and adaptation field), or null.
function packetPayload(ts, i) {
  if (!(ts[i + 3] & 0x10)) return null; // adaptation field only
  let p = i + 4;
  if (ts[i + 3] & 0x20) p += 1 + ts[p];
  return p < i + 188 ? ts.subarray(p, i + 188) : null;
}

// Reassembles the PSI section starting in the packet at offset `start` (payload_unit_start set),
// following continuation packets of the same PID. Returns the section from table_id on, or null.
function readSection(ts, start, pid) {
  const first = packetPayload(ts, start);
  if (!first) return null;
  let sec = first.subarray(1 + first[0]); // skip pointer_field
  if (sec.length < 3) return null;
  const need = 3 + (((sec[1] & 0x0f) << 8) | sec[2]);
  for (let i = start + 188; sec.length < need && i + 188 <= ts.length; i += 188) {
    const pidHere = ((ts[i + 1] & 0x1f) << 8) | ts[i + 2];
    if (ts[i] !== 0x47 || pidHere !== pid || ts[i + 1] & 0x40) continue;
    const more = packetPayload(ts, i);
    if (more) sec = Buffer.concat([sec, more]);
  }
  return sec.length >= need ? sec.subarray(0, need) : null;
}

// PID of the first program's PMT from a PAT section, or -1.
function pmtPidFromPat(pat) {
  if (!pat || pat[0] !== 0x00 || pat.length < 12 || crc32(pat) !== 0) return -1;
  for (let q = 8; q + 4 <= pat.length - 4; q += 4) {
    if (((pat[q] << 8) | pat[q + 1]) !== 0) return ((pat[q + 2] & 0x1f) << 8) | pat[q + 3];
  }
  return -1;
}

// Cuts an HTTP download of an MPEG-TS file into whole packets: each call returns the packets completed by
// `data` (may be empty) and keeps the rest for the next call.
function createPacketAligner() {
  let rem = Buffer.alloc(0);
  return (data) => {
    const buf = rem.length ? Buffer.concat([rem, data]) : data;
    const end = buf.length - (buf.length % 188);
    rem = Buffer.from(buf.subarray(end));
    return buf.subarray(0, end);
  };
}

// Incremental PAT/PMT scanner for a live MPEG-TS stream (one UDP datagram at a time).
// Feed chunks to `scan(chunk)`; returns `{ video, audio }` once a complete, valid PMT is seen, else null.
function createPmtScanner() {
  let pmtPid = -1;
  let pmtBuf = null; // { sec, need } while assembling a multi-packet PMT
  return (chunk) => {
    for (let i = 0; i + 188 <= chunk.length; i += 188) {
      if (chunk[i] !== 0x47) continue;
      const pid = ((chunk[i + 1] & 0x1f) << 8) | chunk[i + 2];
      const pusi = (chunk[i + 1] & 0x40) !== 0;
      if (pid === 0 && pusi && pmtPid < 0) {
        pmtPid = pmtPidFromPat(readSection(chunk, i, 0));
        continue;
      }
      if (pmtPid < 0 || pid !== pmtPid) continue;
      if (pusi) {
        const first = packetPayload(chunk, i);
        if (!first || 1 + first[0] >= first.length) {
          pmtBuf = null;
          continue;
        }
        const sec = Buffer.from(first.subarray(1 + first[0]));
        const need = sec.length >= 3 ? 3 + (((sec[1] & 0x0f) << 8) | sec[2]) : -1;
        pmtBuf = { sec, need };
      } else {
        if (!pmtBuf) continue;
        const more = packetPayload(chunk, i);
        if (more) pmtBuf.sec = Buffer.concat([pmtBuf.sec, more]);
        if (pmtBuf.need < 0 && pmtBuf.sec.length >= 3) {
          pmtBuf.need = 3 + (((pmtBuf.sec[1] & 0x0f) << 8) | pmtBuf.sec[2]);
        }
      }
      if (pmtBuf.need >= 3 && pmtBuf.sec.length >= pmtBuf.need) {
        const section = pmtBuf.sec.subarray(0, pmtBuf.need);
        pmtBuf = null;
        if (section[0] === 0x02 && section.length >= 16 && crc32(section) === 0) {
          return { video: videoStream(section), audio: audioStreams(section) };
        }
      }
    }
    return null;
  };
}

// Describes video and audio streams of an MPEG-TS sample from its PAT and PMT:
// { video: { pid, codec } | null, audio: [{ pid, codec, lang, purpose, channels }] }.
// Returns null until both tables have been seen.
// purpose: 'description' | 'clear' | 'spoken-subtitles' | 'music-effects' | null
function parsePmt(ts) {
  return createPmtScanner()(ts);
}

function videoStream(pmt) {
  const end = pmt.length - 4; // CRC
  const start = 12 + (((pmt[10] & 0x0f) << 8) | pmt[11]);
  for (let q = start; q + 5 <= end;) {
    const codec = VIDEO_STREAM_TYPES[pmt[q]];
    if (codec) return { pid: ((pmt[q + 1] & 0x1f) << 8) | pmt[q + 2], codec };
    q = Math.min(end, q + 5 + (((pmt[q + 3] & 0x0f) << 8) | pmt[q + 4]));
  }
  return null;
}

function audioStreams(pmt) {
  const end = pmt.length - 4; // CRC
  const out = [];
  const start = 12 + (((pmt[10] & 0x0f) << 8) | pmt[11]);
  for (let q = start; q + 5 <= end;) {
    const type = pmt[q];
    const esEnd = Math.min(end, q + 5 + (((pmt[q + 3] & 0x0f) << 8) | pmt[q + 4]));
    const s = { pid: ((pmt[q + 1] & 0x1f) << 8) | pmt[q + 2], codec: AUDIO_STREAM_TYPES[type] || null };
    s.lang = '';
    s.purpose = null;
    s.channels = null;
    let suppLang = '';
    for (let d = q + 5; d + 2 <= esEnd;) {
      const tag = pmt[d];
      const len = pmt[d + 1];
      if (d + 2 + len > esEnd) break;
      const b = pmt.subarray(d + 2, d + 2 + len);
      d += 2 + len;
      if (tag === 0x0a && b.length >= 4) {
        if (!s.lang) s.lang = b.toString('latin1', 0, 3);
        s.purpose = s.purpose || ISO639_AUDIO_TYPE[b[3]] || null;
      } else if ((tag === 0x6a || tag === 0x7a) && b.length >= 2 && b[0] & 0x80) {
        // component_type as sent, also 0x00 (complete main, mono): nothing is corrected here.
        s.codec = tag === 0x6a ? 'AC-3' : 'E-AC-3';
        s.channels = AC3_CHANNELS[b[1] & 0x07];
        s.purpose = s.purpose || AC3_SERVICE[(b[1] >> 3) & 0x07];
      } else if (tag === 0x6a || tag === 0x7a) {
        s.codec = tag === 0x6a ? 'AC-3' : 'E-AC-3';
      } else if (tag === 0x7c) {
        s.codec = 'AAC';
      } else if (tag === 0x7f && b[0] === 0x06 && b.length >= 2) {
        // DVB supplementary_audio_descriptor: editorial classification and language beat ISO 639 regardless of order
        s.purpose = SUPPLEMENTARY_EDITORIAL[(b[1] >> 2) & 0x1f] || s.purpose;
        if (b[1] & 0x01 && b.length >= 5) suppLang = b.toString('latin1', 2, 5);
      }
    }
    if (suppLang) s.lang = suppLang;
    // purpose comes only from descriptors. A code like "NAR" is passed on as the language; the app names it.
    if (s.codec) out.push(s);
    q = esEnd;
  }
  return out;
}

// Audio frame headers: what the frames themselves carry (format, channel layout, bitrate, sample rate),
// independent of the PMT. Mirrors frame_info() in tools/ts-info.py. Shown only in Stream info; labels and
// badges stay with the PMT as sent.
const AC3_RATES = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
const MP2_RATES = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
const MP2_LSF_RATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MP2_MODES = ['stereo', 'joint stereo', 'dual mono', 'mono'];
const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];
const AAC_CHANNELS = [null, 'mono', 'stereo', '3.0', '4.0', '5.0', '5.1', '7.1'];

// AC-3 / E-AC-3 audio coding mode and LFE flag as a layout: "1.0", "2.0", "5.1", "dual mono" (1+1).
function acLayout(acmod, lfe) {
  if (acmod === 0) return 'dual mono';
  const front = [1, 1, 2, 3, 2, 3, 2, 3][acmod];
  const surround = [0, 0, 0, 0, 1, 1, 2, 2][acmod];
  return front + surround + '.' + lfe;
}

function ac3Frame(es, i) {
  const bsid = es[i + 5] >> 3;
  if (bsid <= 10) {
    const fscod = es[i + 4] >> 6;
    const frm = es[i + 4] & 0x3f;
    if (fscod > 2 || frm > 37) return null;
    const bits = (es[i + 6] << 8) | es[i + 7];
    let pos = 0;
    const take = (n) => {
      pos += n;
      return (bits >> (16 - pos)) & ((1 << n) - 1);
    };
    const acmod = take(3);
    if (acmod & 1 && acmod !== 1) take(2); // cmixlev
    if (acmod & 4) take(2); // surmixlev
    if (acmod === 2) take(2); // dsurmod
    return {
      format: 'AC-3',
      layout: acLayout(acmod, take(1)),
      kbps: AC3_RATES[frm >> 1],
      hz: [48000, 44100, 32000][fscod],
    };
  }
  if (bsid <= 16) {
    const b = es[i + 4];
    const fscod = b >> 6;
    const hz = fscod < 3 ? [48000, 44100, 32000][fscod] : [24000, 22050, 16000, 0][(b >> 4) & 3];
    if (!hz) return null;
    const blocks = fscod < 3 ? [1, 2, 3, 6][(b >> 4) & 3] : 6;
    const words = (((es[i + 2] & 0x07) << 8) | es[i + 3]) + 1;
    const kbps = Math.round((words * 16 * hz) / (blocks * 256) / 1000);
    return { format: 'E-AC-3', layout: acLayout((b >> 1) & 7, b & 1), kbps, hz };
  }
  return null;
}

// Header of the first audio frame in `es` (elementary stream bytes), or null. `codec` is the PMT's.
function audioFrameInfo(codec, es) {
  if (codec === 'AC-3' || codec === 'E-AC-3') {
    for (let i = es.indexOf(0x0b); i >= 0 && i + 8 <= es.length; i = es.indexOf(0x0b, i + 1)) {
      if (es[i + 1] !== 0x77) continue;
      const f = ac3Frame(es, i);
      if (f) return f;
    }
  } else if (codec === 'MP2') {
    for (let i = 0; i + 4 <= es.length; i++) {
      // Sync, MPEG-1 or MPEG-2 (version 01 is reserved, MPEG-2.5 has no Layer II), Layer II.
      if (es[i] !== 0xff || (es[i + 1] & 0xf0) !== 0xf0 || ((es[i + 1] >> 1) & 3) !== 2) continue;
      const br = es[i + 2] >> 4;
      const sr = (es[i + 2] >> 2) & 3;
      if (br === 0 || br === 15 || sr === 3) continue;
      const mpeg1 = (es[i + 1] & 0x08) !== 0;
      return {
        format: 'MP2',
        layout: MP2_MODES[es[i + 3] >> 6],
        kbps: (mpeg1 ? MP2_RATES : MP2_LSF_RATES)[br],
        hz: [44100, 48000, 32000][sr] / (mpeg1 ? 1 : 2),
      };
    }
  } else if (codec === 'AAC') {
    for (let i = 0; i + 7 <= es.length; i++) {
      if (es[i] !== 0xff || (es[i + 1] & 0xf6) !== 0xf0) continue;
      const sr = (es[i + 2] >> 2) & 0x0f;
      if (sr >= AAC_RATES.length) continue;
      const ch = ((es[i + 2] & 1) << 2) | (es[i + 3] >> 6);
      return { format: 'AAC (ADTS)', layout: AAC_CHANNELS[ch] || null, kbps: null, hz: AAC_RATES[sr] };
    }
    if (es.length >= 2 && ((es[0] << 3) | (es[1] >> 5)) === 0x2b7) {
      return { format: 'AAC (LATM)', layout: null, kbps: null, hz: null };
    }
  }
  return null;
}

// Video sequence header / SPS: coded size, scan and frame rate as sent. Mirrors sps_info() in tools/ts-info.py.
// scan: 'progressive' | 'interlaced' | null (not signalled). Interlaced means the stream is coded for fields:
// MPEG-2 progressive_sequence 0, H.264 frame_mbs_only_flag 0, HEVC interlaced_source_flag. fps: frames per
// second, only if the stream carries it (MPEG-2 always, H.264 in the SPS's VUI, HEVC in the VPS).
const MPEG2_RATES = [null, 23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
const MPEG2_SEQUENCE = Buffer.from([0, 0, 1, 0xb3]);
const MPEG2_EXTENSION = Buffer.from([0, 0, 1, 0xb5]);
const START_CODE = Buffer.from([0, 0, 1]);
const H264_HIGH_PROFILES = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];

// NAL unit payload without emulation prevention bytes (00 00 03 -> 00 00).
function unescapeNal(b) {
  const out = [];
  let zeros = 0;
  for (let i = 0; i < b.length; i++) {
    if (zeros >= 2 && b[i] === 3) {
      zeros = 0;
      continue;
    }
    out.push(b[i]);
    zeros = b[i] === 0 ? zeros + 1 : 0;
  }
  return Buffer.from(out);
}

// Big-endian bit reader with Exp-Golomb codes; throws RangeError past the end.
function bitReader(buf) {
  let pos = 0;
  const u = (n) => {
    let v = 0;
    for (let k = 0; k < n; k++, pos++) {
      if (pos >> 3 >= buf.length) throw new RangeError('end of data');
      v = v * 2 + ((buf[pos >> 3] >> (7 - (pos & 7))) & 1);
    }
    return v;
  };
  const ue = () => {
    let zeros = 0;
    while (u(1) === 0) if (++zeros > 31) throw new RangeError('bad Exp-Golomb code');
    return Math.pow(2, zeros) - 1 + u(zeros);
  };
  const se = () => {
    const k = ue();
    return k % 2 ? (k + 1) / 2 : -k / 2;
  };
  return { u, ue, se };
}

function mpeg2Sequence(es) {
  const i = es.indexOf(MPEG2_SEQUENCE);
  if (i < 0 || i + 8 > es.length) return null;
  const j = es.indexOf(MPEG2_EXTENSION, i + 8);
  const ext = j > 0 && j + 6 <= es.length && es[j + 4] >> 4 === 1; // sequence_extension
  return {
    codec: 'MPEG-2',
    width: (es[i + 4] << 4) | (es[i + 5] >> 4),
    height: ((es[i + 5] & 0x0f) << 8) | es[i + 6],
    scan: ext ? (es[j + 5] & 0x08 ? 'progressive' : 'interlaced') : null,
    fps: MPEG2_RATES[es[i + 7] & 0x0f] || null,
  };
}

function h264Sps(d) {
  const r = bitReader(d);
  const profile = r.u(8);
  r.u(16); // constraint flags, level_idc
  r.ue(); // seq_parameter_set_id
  let chroma = 1;
  if (H264_HIGH_PROFILES.indexOf(profile) >= 0) {
    chroma = r.ue();
    if (chroma === 3) r.u(1);
    r.ue(); // bit_depth_luma_minus8
    r.ue(); // bit_depth_chroma_minus8
    r.u(1);
    if (r.u(1)) {
      for (let n = 0; n < (chroma !== 3 ? 8 : 12); n++) {
        if (!r.u(1)) continue;
        let last = 8;
        let next = 8;
        for (let k = 0; k < (n < 6 ? 16 : 64); k++) {
          if (next) next = (last + r.se() + 256) % 256;
          last = next || last;
        }
      }
    }
  }
  r.ue(); // log2_max_frame_num_minus4
  const poc = r.ue();
  if (poc === 0) r.ue();
  else if (poc === 1) {
    r.u(1);
    r.se();
    r.se();
    for (let n = r.ue(); n > 0; n--) r.se();
  }
  r.ue(); // max_num_ref_frames
  r.u(1);
  let width = (r.ue() + 1) * 16;
  const mapUnits = r.ue() + 1;
  const frameMbsOnly = r.u(1);
  if (!frameMbsOnly) r.u(1); // mb_adaptive_frame_field_flag
  r.u(1);
  let height = (2 - frameMbsOnly) * mapUnits * 16;
  if (r.u(1)) {
    const cx = chroma === 1 || chroma === 2 ? 2 : 1;
    const cy = (chroma === 1 ? 2 : 1) * (2 - frameMbsOnly);
    const left = r.ue();
    const right = r.ue();
    const top = r.ue();
    const bottom = r.ue();
    width -= (left + right) * cx;
    height -= (top + bottom) * cy;
  }
  const info = { codec: 'H.264', width, height, scan: frameMbsOnly ? 'progressive' : 'interlaced', fps: null };
  try {
    if (r.u(1)) {
      // VUI: skip to timing_info
      if (r.u(1) && r.u(8) === 255) r.u(32); // aspect ratio
      if (r.u(1)) r.u(1); // overscan
      if (r.u(1)) {
        r.u(4); // video_format, full range
        if (r.u(1)) r.u(24); // colour description
      }
      if (r.u(1)) {
        r.ue(); // chroma sample location
        r.ue();
      }
      if (r.u(1)) {
        const units = r.u(32);
        const scale = r.u(32);
        if (units) info.fps = Math.round((scale / (2 * units)) * 1000) / 1000;
      }
    }
  } catch (e) {
    // a VUI cut off by the probe: size and scan are still known
  }
  return info;
}

// HEVC profile_tier_level(1, subLayers): the general source flags; the rest is skipped.
function hevcProfile(r, subLayers) {
  r.u(8); // profile_space, tier, profile_idc
  r.u(32); // compatibility flags
  const progressive = r.u(1);
  const interlaced = r.u(1);
  r.u(46); // non_packed, frame_only, 43 reserved bits, inbld
  r.u(8); // level_idc
  const sub = [];
  for (let n = 0; n < subLayers; n++) sub.push([r.u(1), r.u(1)]);
  if (subLayers) for (let n = subLayers; n < 8; n++) r.u(2);
  for (const [profilePresent, levelPresent] of sub) {
    if (profilePresent) r.u(88);
    if (levelPresent) r.u(8);
  }
  return { progressive, interlaced };
}

// Frame rate from an HEVC VPS's optional timing info, or null.
function hevcVpsFps(d) {
  const r = bitReader(d);
  const subLayers = (d[1] >> 1) & 7; // vps_max_sub_layers_minus1
  r.u(16); // vps_id, base layer flags, max_layers_minus1, max_sub_layers_minus1, temporal_id_nesting
  r.u(16); // reserved 0xffff
  hevcProfile(r, subLayers);
  const ordering = r.u(1);
  for (let n = ordering ? 0 : subLayers; n <= subLayers; n++) {
    r.ue();
    r.ue();
    r.ue();
  }
  const maxLayerId = r.u(6);
  const layerSets = r.ue();
  for (let n = 0; n < layerSets; n++) r.u(maxLayerId + 1);
  if (!r.u(1)) return null;
  const units = r.u(32);
  const scale = r.u(32);
  return units ? Math.round((scale / units) * 1000) / 1000 : null;
}

function hevcSps(d) {
  const r = bitReader(d);
  r.u(4); // sps_video_parameter_set_id
  const subLayers = r.u(3);
  r.u(1);
  const { progressive, interlaced } = hevcProfile(r, subLayers);
  r.ue(); // sps_seq_parameter_set_id
  const chroma = r.ue();
  if (chroma === 3) r.u(1);
  let width = r.ue();
  let height = r.ue();
  if (r.u(1)) {
    const sx = chroma === 1 || chroma === 2 ? 2 : 1;
    const sy = chroma === 1 ? 2 : 1;
    const left = r.ue();
    const right = r.ue();
    const top = r.ue();
    const bottom = r.ue();
    width -= (left + right) * sx;
    height -= (top + bottom) * sy;
  }
  // progressive_source_flag / interlaced_source_flag: 1/0 or 0/1 as stated; 0/0 unknown, 1/1 per picture.
  const scan = progressive && !interlaced ? 'progressive' : interlaced && !progressive ? 'interlaced' : null;
  return { codec: 'HEVC', width, height, scan, fps: null };
}

// Size, scan and frame rate from the first sequence header / SPS in `es`, or null. `codec` is the PMT's.
function videoSequenceInfo(codec, es) {
  try {
    if (codec === 'MPEG-2') return mpeg2Sequence(es);
    let vpsFps = null; // HEVC: the VPS comes before the SPS
    for (let i = es.indexOf(START_CODE); i >= 0 && i + 4 < es.length; i = es.indexOf(START_CODE, i + 3)) {
      const k = i + 3;
      if (codec === 'H.264' && (es[k] & 0x1f) === 7) return h264Sps(unescapeNal(es.subarray(k + 1, k + 300)));
      if (codec !== 'HEVC') continue;
      const type = (es[k] >> 1) & 0x3f;
      if (type === 32) {
        try {
          vpsFps = hevcVpsFps(unescapeNal(es.subarray(k + 2, k + 200)));
        } catch (e) {
          vpsFps = null; // no frame rate, the SPS still counts
        }
      }
      if (type === 33) return Object.assign(hevcSps(unescapeNal(es.subarray(k + 2, k + 400))), { fps: vpsFps });
    }
  } catch (e) {
    // cut off by the probe: read again from a later PES
  }
  return null;
}

// Bytes of a PES packet collected before its header is read: two TS packets for audio; for video enough
// for the access unit delimiter, SEI and parameter sets in front of the first slice.
const AUDIO_PROBE = 320;
const VIDEO_PROBE = 2048;

// The video bitrate is averaged over at least this long: a shorter window (right after a meter starts) reports none.
// Stream info asks every 1 s.
const RATE_MIN_MS = 800;

// TS packet at `i` has an adaptation field with random_access_indicator set.
const randomAccess = (chunk, i) => (chunk[i + 3] & 0x20) !== 0 && chunk[i + 4] > 0 && (chunk[i + 5] & 0x40) !== 0;

// Reads the header from the start of a collected PES packet of stream `t`.
function readPes(t, now) {
  const pes = t.parts.length === 1 ? t.parts[0] : Buffer.concat(t.parts);
  t.parts = null;
  t.size = 0;
  if (pes.length < 9 || pes[0] !== 0 || pes[1] !== 0 || pes[2] !== 1) return;
  const es = pes.subarray(9 + pes[8]);
  const info = t.video ? videoSequenceInfo(t.codec, es) : audioFrameInfo(t.codec, es);
  if (info) {
    t.info = info;
    t.at = now;
  }
}

// Reads stream headers from a live MPEG-TS stream: each audio track's frame header and the video's sequence
// header / SPS. Feed chunks to `scan(chunk, now)`; a stream is read again at most every `everyMs` (Infinity:
// only the first). `pmt` ({ video, audio } as from createPmtScanner) skips waiting for the next PMT. `result()` = { video: info | null, audio: [frame | null] } with audio in PMT order (the
// app's track index); audio is null until the PMT is seen. `complete()` = every stream has been read.
// `videoKbps(now)` = the video's bitrate (its TS packets) since the previous call (or since its first packet), then starts
// a new window; null while that window is shorter than RATE_MIN_MS. Needs real times in `scan` (multicast).
function createFrameMeter(everyMs, pmt) {
  const scanPmt = createPmtScanner();
  let audio = null;
  let video = null;
  let byPid = null;
  let rateFrom = null; // start of the current bitrate window: the first video packet, then the last videoKbps()
  let rateBytes = 0;
  const stream = (s, isVideo) => ({
    pid: s.pid,
    codec: s.codec,
    video: isVideo,
    info: null,
    at: -Infinity,
    parts: null,
    size: 0,
  });
  const useStreams = (p) => {
    audio = p.audio.map((a) => stream(a, false));
    video = p.video ? stream(p.video, true) : null;
    byPid = new Map(audio.concat(video ? [video] : []).map((t) => [t.pid, t]));
  };
  if (pmt) useStreams(pmt);
  return {
    scan(chunk, now) {
      if (!audio) {
        const found = scanPmt(chunk);
        if (!found) return;
        useStreams(found);
      }
      for (let i = 0; i + 188 <= chunk.length; i += 188) {
        if (chunk[i] !== 0x47) continue;
        const t = byPid.get(((chunk[i + 1] & 0x1f) << 8) | chunk[i + 2]);
        if (!t) continue;
        if (t.video) {
          if (rateFrom === null) rateFrom = now;
          rateBytes += 188; // whole TS packets, as tools/ts-info.py counts
        }
        const pusi = (chunk[i + 1] & 0x40) !== 0;
        if (!pusi && !t.parts) continue;
        const pl = packetPayload(chunk, i);
        if (!pl) continue;
        if (pusi) {
          if (t.parts) readPes(t, now); // the previous PES was shorter than the probe
          if (now - t.at < everyMs) continue;
          // Once read, video is read again only at a keyframe (random_access_indicator), not from every
          // frame until the next SPS. Some channels send an SPS more often than the flag (233.50.230.5).
          if (t.video && t.info && !randomAccess(chunk, i)) continue;
          t.parts = [];
        }
        t.parts.push(Buffer.from(pl));
        t.size += pl.length;
        if (t.size >= (t.video ? VIDEO_PROBE : AUDIO_PROBE)) readPes(t, now);
      }
    },
    result: () => ({ video: video ? video.info : null, audio: audio ? audio.map((t) => t.info) : null }),
    complete: () => !!audio && audio.length > 0 && audio.every((t) => t.info) && (!video || !!video.info),
    videoKbps(now) {
      if (rateFrom === null || now - rateFrom < RATE_MIN_MS) return null;
      const kbps = Math.round((rateBytes * 8) / (now - rateFrom)); // bits per ms = kbit/s
      rateFrom = now;
      rateBytes = 0;
      return kbps;
    },
  };
}

// CRC-32/MPEG-2 as used by PSI sections (poly 0x04C11DB7, init 0xFFFFFFFF, no reflection, no xor-out).
function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) {
    crc ^= b << 24;
    for (let k = 0; k < 8; k++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  return crc >>> 0;
}

// PMT section with every audio stream except `keepPid` removed, plus the set of removed audio PIDs.
// Returns null if `keepPid` is not an audio stream of this PMT.
function rewritePmt(pmt, keepPid) {
  const audio = audioStreams(pmt).map((s) => s.pid);
  if (!audio.includes(keepPid)) return null;
  const drop = new Set(audio.filter((pid) => pid !== keepPid));
  const end = pmt.length - 4;
  const start = 12 + (((pmt[10] & 0x0f) << 8) | pmt[11]);
  const parts = [pmt.subarray(0, start)];
  for (let q = start; q + 5 <= end;) {
    const esEnd = Math.min(end, q + 5 + (((pmt[q + 3] & 0x0f) << 8) | pmt[q + 4]));
    if (!drop.has(((pmt[q + 1] & 0x1f) << 8) | pmt[q + 2])) parts.push(pmt.subarray(q, esEnd));
    q = esEnd;
  }
  const body = Buffer.concat(parts); // a copy, safe to modify
  const sectionLength = body.length - 3 + 4;
  body[1] = (body[1] & 0xf0) | ((sectionLength >> 8) & 0x0f);
  body[2] = sectionLength & 0xff;
  const crc = crc32(body);
  return {
    section: Buffer.concat([body, Buffer.from([crc >>> 24, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff])]),
    drop,
  };
}

// One or more TS packets carrying a PSI section, reusing the original header (PID, scrambling)
// and assigning consecutive continuity counters starting at `cc`. Returns { packets, nextCc }.
function psiPackets(header, section, cc) {
  const packets = [];
  let offset = 0;
  let first = true;
  while (offset < section.length) {
    const p = Buffer.alloc(188, 0xff);
    header.copy(p, 0, 0, 4);
    if (first) {
      p[1] |= 0x40; // payload_unit_start
      p[3] = (header[3] & 0xc0) | 0x10 | (cc & 0x0f); // payload only, no adaptation field
      p[4] = 0; // pointer_field
      const n = Math.min(183, section.length - offset);
      section.copy(p, 5, offset, offset + n);
      offset += n;
      first = false;
    } else {
      p[1] &= ~0x40;
      p[3] = (header[3] & 0xc0) | 0x10 | (cc & 0x0f);
      const n = Math.min(184, section.length - offset);
      section.copy(p, 4, offset, offset + n);
      offset += n;
    }
    cc = (cc + 1) & 0x0f;
    packets.push(p);
  }
  return { packets, nextCc: cc };
}

// Stateful filter for a live MPEG-TS stream that keeps only the audio stream `keepPid`: the PMT is
// rewritten to list just that audio stream and the packets of all other audio streams are dropped.
// The player then sees a single audio track and never has to switch tracks (which desyncs webOS).
function createAudioFilter(keepPid) {
  let pmtPid = -1;
  let drop = null; // audio PIDs to remove, known after the first PMT
  let ready = false; // nothing is forwarded until the first PAT and PMT have been processed
  let pmtBuf = null; // { header, raw, sec, need } while assembling a (possibly multi-packet) PMT
  let pmtCc = -1;
  return (chunk) => {
    // Kept packets are passed on as runs of the input (views, not copies): a run ends at a dropped or
    // replaced packet. A chunk that keeps every packet is returned as one view of itself.
    const out = [];
    let run = -1; // start of the current run of kept packets
    const keep = (i) => {
      if (run < 0) run = i;
    };
    const cut = (end) => {
      if (run >= 0 && end > run) out.push(chunk.subarray(run, end));
      run = -1;
    };
    let i = 0;
    for (; i + 188 <= chunk.length; i += 188) {
      if (chunk[i] !== 0x47) {
        cut(i);
        continue;
      }
      const pid = ((chunk[i + 1] & 0x1f) << 8) | chunk[i + 2];
      const pusi = (chunk[i + 1] & 0x40) !== 0;
      if (pid === 0 && pusi) {
        if (pmtPid < 0) pmtPid = pmtPidFromPat(readSection(chunk, i, 0));
        if (pmtPid >= 0) keep(i);
        else cut(i);
        continue;
      }
      if (pmtPid < 0) {
        cut(i);
        continue;
      }
      if (pid === pmtPid) {
        if (pusi) {
          const first = packetPayload(chunk, i);
          if (!first || 1 + first[0] >= first.length) {
            pmtBuf = null;
            if (ready) keep(i);
            else cut(i);
            continue;
          }
          const sec = Buffer.from(first.subarray(1 + first[0]));
          const need = sec.length >= 3 ? 3 + (((sec[1] & 0x0f) << 8) | sec[2]) : -1;
          pmtBuf = {
            header: Buffer.from(chunk.subarray(i, i + 4)),
            raw: [Buffer.from(chunk.subarray(i, i + 188))],
            sec,
            need,
          };
        } else {
          if (!pmtBuf) {
            cut(i);
            continue;
          }
          pmtBuf.raw.push(Buffer.from(chunk.subarray(i, i + 188)));
          const more = packetPayload(chunk, i);
          if (more) pmtBuf.sec = Buffer.concat([pmtBuf.sec, more]);
          if (pmtBuf.need < 0 && pmtBuf.sec.length >= 3) {
            pmtBuf.need = 3 + (((pmtBuf.sec[1] & 0x0f) << 8) | pmtBuf.sec[2]);
          }
        }
        cut(i); // PMT packets are held until the section is complete, then sent (rewritten) in their place
        if (pmtBuf.need >= 3 && pmtBuf.sec.length >= pmtBuf.need) {
          const { header, raw, sec, need } = pmtBuf;
          pmtBuf = null;
          const section = sec.subarray(0, need);
          if (section[0] === 0x02 && (section.length < 16 || crc32(section) !== 0)) continue;
          const rewritten = section[0] === 0x02 ? rewritePmt(section, keepPid) : null;
          ready = true;
          if (rewritten) {
            drop = rewritten.drop;
            if (pmtCc < 0) pmtCc = header[3] & 0x0f;
            const res = psiPackets(header, rewritten.section, pmtCc);
            pmtCc = res.nextCc;
            for (const p of res.packets) out.push(p);
          } else {
            for (const p of raw) out.push(p); // keepPid not in PMT or unexpected table: pass through
          }
        }
        continue;
      }
      if (!ready || (drop && drop.has(pid))) cut(i);
      else keep(i);
    }
    cut(i);
    return out.length === 1 ? out[0] : Buffer.concat(out);
  };
}

// Bytes written to an HTTP response that the client has not read yet.
function backlog(res) {
  if (typeof res.writableLength === 'number') return res.writableLength;
  return (res.socket && res.socket.bufferSize) || 0;
}

// The last `maxMs` of a live stream, at most `maxBytes`, as the chunks it arrived in. The webOS player
// starts about 0.5 s after it has ~5 s of video, so a new client that gets this buffer in one burst
// starts almost at once instead of waiting ~5 s for the video to arrive live.
function createStreamBuffer(maxMs, maxBytes) {
  let chunks = []; // { t, data }, oldest first; entries before `start` are already dropped
  let start = 0;
  let bytes = 0;
  return {
    push(data, now) {
      chunks.push({ t: now, data });
      bytes += data.length;
      while (start < chunks.length - 1 && (now - chunks[start].t > maxMs || bytes > maxBytes)) {
        bytes -= chunks[start].data.length;
        start++;
      }
      if (start > 1024) {
        chunks = chunks.slice(start);
        start = 0;
      }
    },
    chunks: () => chunks.slice(start).map((c) => c.data),
    bytes: () => bytes,
    // Time span covered, from the oldest to the newest chunk.
    ms: () => (chunks.length > start ? chunks[chunks.length - 1].t - chunks[start].t : 0),
  };
}

module.exports = {
  backlog,
  carriesPids,
  payload,
  parseUdpPath,
  allowedHlsUrl,
  parseHlsPath,
  parseHlsInfoPath,
  parsePlaylist,
  newSegments,
  createPacketAligner,
  createPmtScanner,
  parsePmt,
  crc32,
  rewritePmt,
  createAudioFilter,
  createStreamBuffer,
  audioFrameInfo,
  videoSequenceInfo,
  createFrameMeter,
};
