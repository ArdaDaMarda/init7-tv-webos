// Audio frame headers and video sequence headers / SPS read from the stream itself (Stream info).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  audioFrameInfo,
  createFrameMeter,
  createPmtScanner,
  crc32,
  videoSequenceInfo,
} = require('../src/service/relay-core.js');

// AC-3 syncinfo + BSI start: bsid 8, bsmod 0, 48 kHz. `bsi` = the byte after bsmod (acmod first).
const ac3 = (frm, bsi) => Buffer.from([0x0b, 0x77, 0, 0, frm, 0x40, bsi, 0]);
// MPEG-1 Layer II header: 256 kbit/s, 48 kHz; `mode` 0 stereo, 1 joint stereo, 2 dual mono, 3 mono.
const mp2 = (mode) => Buffer.from([0xff, 0xfd, 0xc4, mode << 6]);

test('AC-3 frame headers give layout, bitrate and sample rate as the frames carry them', () => {
  // acmod 2 (2/0), dsurmod, lfeon 0 -> 010 00 0
  assert.deepEqual(audioFrameInfo('AC-3', ac3(0x1c, 0x40)), { format: 'AC-3', layout: '2.0', kbps: 384, hz: 48000 });
  // acmod 7 (3/2), cmixlev, surmixlev, lfeon 1 -> 111 00 00 1
  assert.deepEqual(audioFrameInfo('AC-3', ac3(0x1e, 0xe1)), { format: 'AC-3', layout: '5.1', kbps: 448, hz: 48000 });
  // acmod 1 (1/0), lfeon 0
  assert.equal(audioFrameInfo('AC-3', ac3(0x16, 0x20)).layout, '1.0');
  // acmod 0 (1+1)
  assert.equal(audioFrameInfo('AC-3', ac3(0x16, 0x00)).layout, 'dual mono');
  // The sync word is searched for, so bytes before it are skipped.
  assert.equal(audioFrameInfo('AC-3', Buffer.concat([Buffer.from([0x0b, 0, 9]), ac3(0x1c, 0x40)])).kbps, 384);
});

test('E-AC-3 frame headers compute the bitrate from the frame size', () => {
  // bsid 16; frmsiz 767 (768 words); 48 kHz, 6 blocks, acmod 7, lfeon 1
  const f = audioFrameInfo('E-AC-3', Buffer.from([0x0b, 0x77, 0x02, 0xff, 0x3f, 0x80, 0, 0]));
  assert.deepEqual(f, { format: 'E-AC-3', layout: '5.1', kbps: 384, hz: 48000 });
});

test('MP2 frame headers give the mode as sent, also joint stereo', () => {
  assert.deepEqual(audioFrameInfo('MP2', mp2(0)), { format: 'MP2', layout: 'stereo', kbps: 256, hz: 48000 });
  assert.equal(audioFrameInfo('MP2', mp2(1)).layout, 'joint stereo');
  assert.equal(audioFrameInfo('MP2', mp2(2)).layout, 'dual mono');
  assert.equal(audioFrameInfo('MP2', mp2(3)).layout, 'mono');
  // MPEG-2 low sample rates (version 10): own bitrate table, half the sample rate.
  const lsf = Buffer.from([0xff, 0xf5, 0xc4, 0]);
  assert.deepEqual(audioFrameInfo('MP2', lsf), { format: 'MP2', layout: 'stereo', kbps: 128, hz: 24000 });
});

test('no frame header is made up from bytes that are not one', () => {
  assert.equal(audioFrameInfo('AC-3', Buffer.alloc(64)), null);
  assert.equal(audioFrameInfo('AC-3', Buffer.from([0x0b, 0x77, 0, 0, 0xff, 0x40, 0x40, 0])), null); // frmsizecod 63
  assert.equal(audioFrameInfo('MP2', Buffer.from([0xff, 0xfd, 0xf4, 0])), null); // bitrate index 15
  assert.equal(audioFrameInfo('MP2', Buffer.alloc(64, 0xff)), null);
  assert.equal(audioFrameInfo('MP2', Buffer.from([0xff, 0xed, 0xc4, 0])), null); // version 01 is reserved
  assert.equal(audioFrameInfo('MP2', Buffer.from([0xff, 0xe5, 0xc4, 0])), null); // MPEG-2.5 has no Layer II
  assert.equal(audioFrameInfo('H.264', ac3(0x1c, 0x40)), null);
});

// Parameter sets as Init7 sends them (12 Dec 2026), start code included: codec settings only, no picture.
const hex = (x) => Buffer.from(x, 'hex');
const SPS_720P50 = hex('00000167640020ac721405005bb011000003000100000300649cb1c3085800'); // SRF 1
const SPS_1080I25 = hex('00000167640028ac34a501e0111f780a10101014000003000400000300ca5000'); // Channel 4
const HEVC_1080P50 = hex(
  '00000140010c01ffff216000000300b0000003000003007b14860300000300010000030032e800' + // VPS
    '000001420101216000000300b0000003000003007ba003c08010e590521ae4213555843fffffffffffffff918828d087fff' +
    'ffffffffffff918828d087fffffffffffffff92bc0414000003000400000300cbc5781cdc0017d78002faffcb1c3900', // SPS
); // SRF 1 FHD
// MPEG-2 sequence header 720×576, 25 fps, and a sequence_extension with progressive_sequence 0 or 1.
const mpeg2 = (progressive) => hex('000001b32d024033ffffe018000001b514' + (progressive ? '8a' : '82') + '000100');

test('video sequence headers give size, scan and frame rate as sent', () => {
  const v = (codec, width, height, scan, fps) => ({ codec, width, height, scan, fps });
  assert.deepEqual(videoSequenceInfo('H.264', SPS_720P50), v('H.264', 1280, 720, 'progressive', 50));
  assert.deepEqual(videoSequenceInfo('H.264', SPS_1080I25), v('H.264', 1920, 1080, 'interlaced', 25));
  assert.deepEqual(videoSequenceInfo('HEVC', HEVC_1080P50), v('HEVC', 1920, 1080, 'progressive', 50));
  assert.deepEqual(videoSequenceInfo('MPEG-2', mpeg2(false)), v('MPEG-2', 720, 576, 'interlaced', 25));
  assert.equal(videoSequenceInfo('MPEG-2', mpeg2(true)).scan, 'progressive');
  // An AUD in front, as in every access unit.
  assert.equal(videoSequenceInfo('H.264', Buffer.concat([hex('0000000109f0'), SPS_720P50])).height, 720);
});

test('video headers that are cut off or missing give nothing, not a guess', () => {
  assert.equal(videoSequenceInfo('H.264', SPS_720P50.subarray(0, 10)), null);
  assert.equal(videoSequenceInfo('HEVC', HEVC_1080P50.subarray(0, 60)), null); // VPS only
  assert.equal(videoSequenceInfo('H.264', hex('0000000109f000000141')), null); // no SPS in this PES
  // Without its sequence_extension the scan isn't known; size and rate still are.
  assert.deepEqual(videoSequenceInfo('MPEG-2', hex('000001b32d024033ffffe018')), {
    codec: 'MPEG-2',
    width: 720,
    height: 576,
    scan: null,
    fps: 25,
  });
  // HEVC whose source flags say neither progressive nor interlaced only: scan unknown.
  const flags00 = Buffer.from(HEVC_1080P50);
  const spsAt = flags00.indexOf(hex('00000142')) + 5; // after start code and NAL header
  // general_progressive_source_flag and general_interlaced_source_flag = 0: payload byte 6, which sits after one
  // emulation prevention byte (00 00 03) in the raw NAL.
  flags00[spsAt + 7] &= 0x3f;
  assert.equal(videoSequenceInfo('HEVC', flags00).scan, null);
});

// Tiny MPEG-TS stream: PAT, PMT with an AC-3 (PID 257) and an MP2 track (PID 258), PES packets.
function psi(pid, tableId, body) {
  const len = body.length + 4;
  const sec = Buffer.concat([Buffer.from([tableId, 0xb0 | (len >> 8), len & 0xff]), body]);
  const c = crc32(sec);
  const p = Buffer.alloc(188, 0xff);
  Buffer.from([0x47, 0x40 | (pid >> 8), pid & 0xff, 0x10, 0]).copy(p);
  sec.copy(p, 5);
  Buffer.from([c >>> 24, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff]).copy(p, 5 + sec.length);
  return p;
}
const es = (type, pid) => Buffer.from([type, 0xe0 | (pid >> 8), pid & 0xff, 0xf0, 0]);
const pat = psi(0, 0x00, Buffer.from([0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00]));
const pmt = psi(
  0x100,
  0x02,
  Buffer.concat([Buffer.from([0, 1, 0xc1, 0, 0, 0xe1, 0x00, 0xf0, 0]), es(0x1b, 256), es(0x81, 257), es(0x03, 258)]),
);
// A PES packet with a PTS around `frame`, split into TS packets (the first with payload_unit_start; with
// `rai` also an adaptation field with random_access_indicator, as broadcasters mark keyframes).
function pes(pid, frame, size, rai = false) {
  const data = Buffer.alloc(size, 0);
  Buffer.from([0, 0, 1, 0xc0, 0, 0, 0x80, 0x80, 5, 0x21, 0, 1, 0, 1]).copy(data);
  frame.copy(data, 14);
  const out = [];
  for (let off = 0; off < size;) {
    const p = Buffer.alloc(188, 0xff);
    const head =
      off === 0 && rai
        ? [0x47, 0x40 | (pid >> 8), pid & 0xff, 0x30, 1, 0x40]
        : [0x47, (off === 0 ? 0x40 : 0) | (pid >> 8), pid & 0xff, 0x10];
    Buffer.from(head).copy(p);
    const n = 188 - head.length;
    data.copy(p, head.length, off, Math.min(size, off + n));
    off += n;
    out.push(p);
  }
  return Buffer.concat(out);
}

test('createFrameMeter reads each track of the PMT, in PMT order, also from PES shorter than its probe', () => {
  const meter = createFrameMeter(1000);
  assert.deepEqual(meter.result(), { video: null, audio: null });
  meter.scan(Buffer.concat([pat, pmt]), 0);
  assert.deepEqual(meter.result(), { video: null, audio: [null, null] });
  // AC-3 PES over two TS packets; MP2 PES in one packet, read when its next PES starts.
  meter.scan(Buffer.concat([pes(257, ac3(0x1c, 0x40), 368), pes(258, mp2(1), 184)]), 10);
  assert.equal(meter.complete(), false);
  meter.scan(pes(258, mp2(1), 184), 20);
  assert.equal(meter.complete(), false, 'the video is still missing');
  meter.scan(pes(256, SPS_720P50, 2208), 30);
  assert.equal(meter.complete(), true);
  assert.deepEqual(meter.result().video, { codec: 'H.264', width: 1280, height: 720, scan: 'progressive', fps: 50 });
  assert.deepEqual(meter.result().audio, [
    { format: 'AC-3', layout: '2.0', kbps: 384, hz: 48000 },
    { format: 'MP2', layout: 'joint stereo', kbps: 256, hz: 48000 },
  ]);
});

test('createFrameMeter measures the video bitrate per window of at least 0.8 s', () => {
  const meter = createFrameMeter(1000, createPmtScanner()(Buffer.concat([pat, pmt])));
  assert.equal(meter.videoKbps(5000), null, 'no video seen yet');
  // 12 TS packets per PES; audio and PSI packets don't count.
  meter.scan(Buffer.concat([pes(256, SPS_720P50, 2208), pes(257, ac3(0x1c, 0x40), 368)]), 1000);
  meter.scan(pes(256, SPS_720P50, 2208), 1500);
  assert.equal(meter.videoKbps(1500), null, 'window of 0.5 s: too short, keeps counting');
  meter.scan(pes(256, SPS_720P50, 2208), 2000);
  assert.equal(meter.videoKbps(2000), Math.round((3 * 12 * 188 * 8) / 1000)); // 3 PES since the first packet at 1000
  // A new window starts at each answer.
  meter.scan(pes(256, SPS_720P50, 2208, true), 2500); // with an adaptation field: 13 packets
  assert.equal(meter.videoKbps(3000), Math.round((13 * 188 * 8) / 1000));
  assert.equal(meter.videoKbps(4000), 0, 'nothing received: 0, not null');
});

test('createFrameMeter reads a track again only after everyMs, so a change shows up', () => {
  const meter = createFrameMeter(1000);
  meter.scan(Buffer.concat([pat, pmt, pes(257, ac3(0x1c, 0x40), 368)]), 0);
  meter.scan(pes(257, ac3(0x1e, 0xe1), 368), 500);
  assert.equal(meter.result().audio[0].layout, '2.0');
  meter.scan(pes(257, ac3(0x1e, 0xe1), 368), 1500);
  assert.equal(meter.result().audio[0].layout, '5.1');
  // Video: the first SPS is read wherever it is; later ones only from PES marked as a random access point,
  // so the frames between keyframes are not collected.
  const v = createFrameMeter(1000);
  v.scan(Buffer.concat([pat, pmt, pes(256, SPS_1080I25, 2208)]), 0);
  assert.equal(v.result().video.height, 1080);
  v.scan(pes(256, SPS_720P50, 2208), 1500);
  assert.equal(v.result().video.height, 1080, 'not a marked keyframe: not read');
  v.scan(pes(256, SPS_720P50, 2208, true), 1600);
  assert.equal(v.result().video.height, 720);
  // Given the feed's PMT, a meter reads from the first packet without waiting for the next PMT.
  const seeded = createFrameMeter(1000, createPmtScanner()(Buffer.concat([pat, pmt])));
  assert.deepEqual(seeded.result().audio, [null, null]);
  seeded.scan(pes(257, ac3(0x1c, 0x40), 368), 0);
  assert.equal(seeded.result().audio[0].layout, '2.0');
  // Infinity: only the first header of each track (an HLS segment is measured once).
  const once = createFrameMeter(Infinity);
  once.scan(Buffer.concat([pat, pmt, pes(257, ac3(0x1c, 0x40), 368)]), 0);
  once.scan(pes(257, ac3(0x1e, 0xe1), 368), 0);
  assert.equal(once.result().audio[0].layout, '2.0');
});
