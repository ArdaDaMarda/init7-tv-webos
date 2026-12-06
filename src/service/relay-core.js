// Pure helpers of the relay, kept free of webOS APIs so they can be unit-tested with Node.

// Init7 sends raw MPEG-TS in UDP; strip an RTP header if a stream ever carries one.
function payload(buf) {
  if (buf[0] === 0x47) return buf;
  if ((buf[0] & 0xc0) === 0x80) return buf.subarray(12 + (buf[0] & 0x0f) * 4);
  return buf;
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

// "/hls?track=<n>&url=<encoded playlist URL>" -> { url, track }, otherwise null. `track` is the index of
// the audio track to keep, in PMT order (0 = all tracks, unfiltered).
function parseHlsPath(reqUrl) {
  const m = /^\/hls\?(.*)$/.exec(reqUrl || '');
  if (!m) return null;
  const params = {};
  for (const part of m[1].split('&')) {
    const eq = part.indexOf('=');
    if (eq > 0) params[part.slice(0, eq)] = part.slice(eq + 1);
  }
  let url;
  try {
    url = decodeURIComponent(params.url || '');
  } catch (e) {
    return null;
  }
  const track = params.track === undefined ? '0' : params.track;
  if (!allowedHlsUrl(url) || !/^\d{1,2}$/.test(track)) return null;
  return { url, track: Number(track) };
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

// Which segments of a freshly loaded playlist to send. `seen` holds the URLs already handled and is
// updated; the first call (`seen` empty) starts with the newest `startCount` segments.
function newSegments(urls, seen, startCount) {
  if (!seen.size) urls.slice(0, Math.max(0, urls.length - startCount)).forEach((u) => seen.add(u));
  const todo = urls.filter((u) => !seen.has(u));
  // Forget segments that left the playlist, so the set stays small over days.
  for (const u of Array.from(seen)) if (!urls.includes(u)) seen.delete(u);
  todo.forEach((u) => seen.add(u));
  return todo;
}

const VIDEO_STREAM_TYPES = { 0x01: 'MPEG-1', 0x02: 'MPEG-2', 0x10: 'MPEG-4', 0x1b: 'H.264', 0x24: 'HEVC' };
const AUDIO_STREAM_TYPES = { 0x03: 'MP2', 0x04: 'MP2', 0x0f: 'AAC', 0x11: 'AAC', 0x81: 'AC-3', 0x87: 'E-AC-3' };
const AC3_CHANNELS = ['mono', 'dual mono', 'stereo', 'stereo', '5.1', '5.1', null, null];
const AC3_SERVICE = [null, 'music-effects', 'description', 'clear', null, null, null, null];
const ISO639_AUDIO_TYPE = [null, null, 'clear', 'description'];
const SUPPLEMENTARY_EDITORIAL = { 1: 'description', 2: 'clear', 3: 'spoken-subtitles', 0x17: 'clear' };

// Payload of the TS packet at offset i (after header and adaptation field), or null.
function packetPayload(ts, i) {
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

// Incremental PAT/PMT scanner for a live MPEG-TS stream (one UDP datagram at a time).
// Feed chunks to `scan(chunk)`; returns the validated PMT section Buffer once seen, else null.
function createPmtSectionScanner() {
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
        if (section[0] === 0x02 && section.length >= 16 && crc32(section) === 0) return section;
      }
    }
    return null;
  };
}

// Feed chunks to `scan(chunk)`; returns `audioStreams(pmt)` as soon as a complete PMT is seen, else null.
function createPmtScanner() {
  const scan = createPmtSectionScanner();
  return (chunk) => {
    const sec = scan(chunk);
    return sec ? audioStreams(sec) : null;
  };
}

// Feed chunks to `scan(chunk)`; returns `{ video, audio }` as soon as a complete PMT is seen, else null.
function createPmtInfoScanner() {
  const scan = createPmtSectionScanner();
  return (chunk) => {
    const sec = scan(chunk);
    return sec ? { video: videoStream(sec), audio: audioStreams(sec) } : null;
  };
}

// Describes the audio streams of an MPEG-TS sample from its PAT and PMT, in PMT order:
// [{ pid, codec, lang, purpose, channels }]. Returns null until both tables have been seen.
// purpose: 'description' | 'clear' | 'spoken-subtitles' | 'music-effects' | null
function parsePmt(ts) {
  return createPmtScanner()(ts);
}

// Describes video and audio streams of an MPEG-TS sample: { video: { pid, codec } | null, audio: [...] }.
function parsePmtInfo(ts) {
  return createPmtInfoScanner()(ts);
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
      } else if ((tag === 0x6a || tag === 0x7a) && b.length >= 2 && b[0] & 0x80 && b[1]) {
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
    if (!s.purpose && /^(nar|qad)$/i.test(s.lang)) s.purpose = 'description';
    if (s.codec) out.push(s);
    q = esEnd;
  }
  return out;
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
    const esEnd = q + 5 + (((pmt[q + 3] & 0x0f) << 8) | pmt[q + 4]);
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
    const out = [];
    for (let i = 0; i + 188 <= chunk.length; i += 188) {
      if (chunk[i] !== 0x47) continue;
      const pid = ((chunk[i + 1] & 0x1f) << 8) | chunk[i + 2];
      const pusi = (chunk[i + 1] & 0x40) !== 0;
      if (pid === 0 && pusi) {
        if (pmtPid < 0) pmtPid = pmtPidFromPat(readSection(chunk, i, 0));
        if (pmtPid >= 0) out.push(chunk.subarray(i, i + 188));
        continue;
      }
      if (pmtPid < 0) continue;
      if (pid === pmtPid) {
        if (pusi) {
          const first = packetPayload(chunk, i);
          if (!first || 1 + first[0] >= first.length) {
            pmtBuf = null;
            if (ready) out.push(chunk.subarray(i, i + 188));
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
          if (!pmtBuf) continue;
          pmtBuf.raw.push(Buffer.from(chunk.subarray(i, i + 188)));
          const more = packetPayload(chunk, i);
          if (more) pmtBuf.sec = Buffer.concat([pmtBuf.sec, more]);
          if (pmtBuf.need < 0 && pmtBuf.sec.length >= 3) {
            pmtBuf.need = 3 + (((pmtBuf.sec[1] & 0x0f) << 8) | pmtBuf.sec[2]);
          }
        }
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
      if (!ready) continue;
      if (drop && drop.has(pid)) continue;
      out.push(chunk.subarray(i, i + 188));
    }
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
  payload,
  parseUdpPath,
  allowedHlsUrl,
  parseHlsPath,
  parsePlaylist,
  newSegments,
  createPmtScanner,
  createPmtInfoScanner,
  parsePmt,
  parsePmtInfo,
  crc32,
  rewritePmt,
  createAudioFilter,
  createStreamBuffer,
};
