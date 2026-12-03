import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { labelText, matchesPlayer, trackLabel } from '../src/app/js/tracks.js';

const require = createRequire(import.meta.url);
const { createPmtScanner, parsePmt, crc32, createAudioFilter } = require('../src/service/relay-core.js');

// --- tiny MPEG-TS builder ------------------------------------------------------------------

function packet(pid, section) {
  const p = Buffer.alloc(188, 0xff);
  p[0] = 0x47;
  p[1] = 0x40 | ((pid >> 8) & 0x1f); // payload_unit_start
  p[2] = pid & 0xff;
  p[3] = 0x10; // payload only
  p[4] = 0; // pointer_field
  section.copy(p, 5);
  return p;
}

function section(tableId, body) {
  const len = body.length + 4; // + CRC (not checked)
  return Buffer.concat([Buffer.from([tableId, 0xb0 | (len >> 8), len & 0xff]), body, Buffer.alloc(4)]);
}

const pat = section(0x00, Buffer.from([0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xe1, 0x00])); // program 1 -> PMT 0x100

function es(type, pid, descriptors) {
  const d = Buffer.concat(descriptors);
  return Buffer.concat([
    Buffer.from([type, 0xe0 | (pid >> 8), pid & 0xff, 0xf0 | (d.length >> 8), d.length & 0xff]),
    d,
  ]);
}
const iso639 = (lang, audioType = 0) =>
  Buffer.concat([Buffer.from([0x0a, 4]), Buffer.from(lang, 'latin1'), Buffer.from([audioType])]);
const supplementary = (editorial) => Buffer.from([0x7f, 2, 0x06, 0x80 | (editorial << 2)]);
const ac3 = (componentType) => Buffer.from([0x6a, 2, 0x80, componentType]);

function pmt(streams) {
  const head = Buffer.from([0x00, 0x01, 0xc1, 0x00, 0x00, 0xe1, 0x00, 0xf0, 0x00]); // program 1, PCR pid, no program info
  return section(0x02, Buffer.concat([head, ...streams]));
}

// Das Erste as seen in VLC: main, audio description, clean audio, AC-3; plus video and teletext.
const dasErste = Buffer.concat([
  packet(0, pat),
  packet(
    0x100,
    pmt([
      es(0x1b, 272, []),
      es(0x03, 273, [iso639('deu')]),
      es(0x03, 274, [iso639('deu', 3), supplementary(1)]),
      es(0x03, 275, [iso639('deu'), supplementary(2)]),
      es(0x06, 283, [iso639('deu'), ac3(0x04)]), // AC-3 in a private stream, 5.1
      es(0x06, 302, [Buffer.from([0x56, 5, 0x64, 0x65, 0x75, 0x09, 0x00])]), // teletext
    ]),
  ),
]);

function dataPacket(pid, cc = 0) {
  const p = Buffer.alloc(188, pid & 0xff);
  p[0] = 0x47;
  p[1] = (pid >> 8) & 0x1f;
  p[2] = pid & 0xff;
  p[3] = 0x10 | (cc & 0x0f);
  return p;
}
const pidsOf = (ts) => {
  const out = [];
  for (let i = 0; i + 188 <= ts.length; i += 188) out.push(((ts[i + 1] & 0x1f) << 8) | ts[i + 2]);
  return out;
};

test('crc32 is CRC-32/MPEG-2', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0x0376e6e7);
});

test('audio filter keeps one audio track and rewrites the PMT with a valid CRC', () => {
  const stream = Buffer.concat([dasErste, ...[272, 273, 274, 275, 283, 302].map((pid) => dataPacket(pid))]);
  const filter = createAudioFilter(274);
  const out = filter(stream);
  assert.deepEqual(pidsOf(out), [0, 0x100, 272, 274, 302]); // other audio PIDs dropped
  assert.deepEqual(
    parsePmt(out).map((s) => [s.pid, s.purpose]),
    [[274, 'description']],
  );
  // a CRC over a section including its CRC is 0 for CRC-32/MPEG-2
  const pmtPayload = out.subarray(188 + 5);
  const sectionLen = 3 + (((pmtPayload[1] & 0x0f) << 8) | pmtPayload[2]);
  assert.equal(crc32(pmtPayload.subarray(0, sectionLen)), 0);
  // later chunks: the filter remembers which PIDs to drop
  assert.deepEqual(pidsOf(filter(Buffer.concat([dataPacket(273, 1), dataPacket(274, 1)]))), [274]);
});

function multiPackets(pid, sec, startCc = 0) {
  const out = [];
  let offset = 0;
  let cc = startCc;
  let first = true;
  while (offset < sec.length) {
    const p = Buffer.alloc(188, 0xff);
    p[0] = 0x47;
    p[1] = (first ? 0x40 : 0x00) | ((pid >> 8) & 0x1f);
    p[2] = pid & 0xff;
    p[3] = 0x10 | (cc & 0x0f);
    if (first) {
      p[4] = 0;
      const n = Math.min(183, sec.length - offset);
      sec.copy(p, 5, offset, offset + n);
      offset += n;
      first = false;
    } else {
      const n = Math.min(184, sec.length - offset);
      sec.copy(p, 4, offset, offset + n);
      offset += n;
    }
    cc = (cc + 1) & 0x0f;
    out.push(p);
  }
  return out;
}

test('audio filter passes the stream through if the PID is not an audio track', () => {
  const out = createAudioFilter(999)(dasErste);
  assert.equal(parsePmt(out).length, 4);
});

test('audio filter drops pre-PAT and pre-PMT packets so no unfiltered PMT or audio leaks', () => {
  const filter = createAudioFilter(274);
  const prePat = Buffer.concat([dataPacket(273), dasErste.subarray(188, 376), dataPacket(272)]);
  assert.equal(filter(prePat).length, 0);
  // PAT arrives, then an unwanted audio packet before the first PMT: only PAT is emitted yet.
  const patAndNoise = Buffer.concat([dasErste.subarray(0, 188), dataPacket(273)]);
  assert.deepEqual(pidsOf(filter(patAndNoise)), [0]);
  // First PMT arrives: rewritten PMT and subsequent non-dropped packets pass through.
  const rest = Buffer.concat([dasErste.subarray(188, 376), dataPacket(272), dataPacket(273), dataPacket(274)]);
  const out = filter(rest);
  assert.deepEqual(pidsOf(out), [0x100, 272, 274]);
  assert.deepEqual(
    parsePmt(Buffer.concat([dasErste.subarray(0, 188), out])).map((s) => s.pid),
    [274],
  );
});

test('audio filter reassembles a PMT spanning two chunks and keeps continuity counters contiguous', () => {
  const longDesc = Buffer.concat([Buffer.from([0x56, 80]), Buffer.alloc(80, 0x20)]);
  const bigPmt = pmt([
    es(0x1b, 272, []),
    es(0x03, 273, [iso639('deu'), longDesc]),
    es(0x03, 274, [iso639('eng')]),
    es(0x03, 275, [iso639('fra'), longDesc]),
  ]);
  assert.ok(bigPmt.length > 183, 'input PMT spans two TS packets');
  const [pmt1, pmt2] = multiPackets(0x100, bigPmt, 5);
  const [pmt3, pmt4] = multiPackets(0x100, bigPmt, 7);

  const filter = createAudioFilter(274);
  // Chunk 1 ends with the first half of the PMT.
  const out1 = filter(Buffer.concat([packet(0, pat), pmt1]));
  assert.deepEqual(pidsOf(out1), [0]);
  // Chunk 2 starts with the continuation packet of the PMT, followed by data.
  const out2 = filter(Buffer.concat([pmt2, dataPacket(273), dataPacket(274)]));
  assert.deepEqual(pidsOf(out2), [0x100, 274]);
  assert.equal(out2[3] & 0x0f, 5); // first rewritten PMT keeps starting cc
  const full = Buffer.concat([out1, out2]);
  assert.deepEqual(
    parsePmt(full).map((s) => [s.pid, s.lang]),
    [[274, 'eng']],
  );
  // Second PMT (which originally jumped cc 5->7) gets contiguous cc=6.
  const out3 = filter(Buffer.concat([pmt3, pmt4]));
  assert.deepEqual(pidsOf(out3), [0x100]);
  assert.equal(out3[3] & 0x0f, 6);
});

test('audio filter splits a rewritten PMT larger than 183 bytes across multiple TS packets', () => {
  const filler = (tag) => Buffer.concat([Buffer.from([tag, 55]), Buffer.alloc(55, 0x41)]);
  const hugePmt = pmt([
    es(0x1b, 272, [filler(0x52)]),
    es(0x03, 273, [iso639('deu')]),
    es(0x03, 274, [iso639('eng')]),
    es(0x06, 302, [filler(0x56)]),
    es(0x06, 303, [filler(0x59)]),
    es(0x05, 304, [filler(0x6f)]),
  ]);
  const pmtPkts = multiPackets(0x100, hugePmt, 15);
  const filter = createAudioFilter(274);
  const out = filter(Buffer.concat([packet(0, pat), ...pmtPkts, dataPacket(273), dataPacket(274)]));

  const pmtOut = [];
  for (let i = 0; i + 188 <= out.length; i += 188) {
    if ((((out[i + 1] & 0x1f) << 8) | out[i + 2]) === 0x100) pmtOut.push(out.subarray(i, i + 188));
  }
  assert.equal(pmtOut.length, 2, 'rewritten PMT spans 2 packets');
  assert.equal((pmtOut[0][1] & 0x40) !== 0, true); // first has PUSI
  assert.equal((pmtOut[1][1] & 0x40) !== 0, false); // continuation clears PUSI
  assert.equal(pmtOut[0][3] & 0x0f, 15);
  assert.equal(pmtOut[1][3] & 0x0f, 0); // cc wraps 15 -> 0
  assert.deepEqual(
    parsePmt(out).map((s) => s.pid),
    [274],
  );
  // Verify CRC-32 across the reassembled multi-packet PMT.
  const sec = Buffer.concat([pmtOut[0].subarray(5), pmtOut[1].subarray(4)]);
  const secLen = 3 + (((sec[1] & 0x0f) << 8) | sec[2]);
  assert.equal(crc32(sec.subarray(0, secLen)), 0);
  assert.deepEqual(pidsOf(out), [0, 0x100, 0x100, 274]);
});

test('parsePmt returns null until PAT and PMT are seen', () => {
  assert.equal(parsePmt(packet(0, pat)), null);
  assert.equal(parsePmt(Buffer.alloc(0)), null);
});

test('createPmtScanner finds a multi-packet PMT incrementally across datagrams', () => {
  const longDesc = Buffer.concat([Buffer.from([0x56, 80]), Buffer.alloc(80, 0x20)]);
  const bigPmt = pmt([
    es(0x1b, 272, []),
    es(0x03, 273, [iso639('deu'), longDesc]),
    es(0x03, 274, [iso639('eng'), longDesc]),
  ]);
  const [pmt1, pmt2] = multiPackets(0x100, bigPmt, 0);
  const scan = createPmtScanner();
  assert.equal(scan(dataPacket(273)), null);
  assert.equal(scan(packet(0, pat)), null);
  assert.equal(scan(pmt1), null);
  assert.deepEqual(
    scan(pmt2).map((s) => [s.pid, s.lang]),
    [
      [273, 'deu'],
      [274, 'eng'],
    ],
  );
});

test('parsePmt lists audio streams with purpose, codec and channels', () => {
  assert.deepEqual(parsePmt(dasErste), [
    { pid: 273, codec: 'MP2', lang: 'deu', purpose: null, channels: null },
    { pid: 274, codec: 'MP2', lang: 'deu', purpose: 'description', channels: null },
    { pid: 275, codec: 'MP2', lang: 'deu', purpose: 'clear', channels: null },
    { pid: 283, codec: 'AC-3', lang: 'deu', purpose: null, channels: '5.1' },
  ]);
});

test('trackLabel combines language, purpose and codec; unknown codes stay visible', () => {
  const [main, ad, clear, dolby] = parsePmt(dasErste);
  assert.deepEqual(trackLabel('de', main), { name: 'Deutsch', purpose: '', codec: 'MP2' });
  assert.equal(labelText(trackLabel('de', ad)), 'Deutsch · Audio description');
  assert.equal(labelText(trackLabel('de', clear)), 'Deutsch · Clean audio');
  assert.equal(trackLabel('de', dolby).codec, 'Dolby Digital 5.1');
  assert.deepEqual(trackLabel('mis', undefined), { name: 'MIS', purpose: '', codec: '' });
});

test('descriptions are only used when they line up with the player tracks', () => {
  const info = parsePmt(dasErste);
  assert.ok(matchesPlayer(info, ['de', 'de', 'de', 'de']));
  assert.ok(matchesPlayer(info, ['deu', 'deu', 'deu', 'deu']));
  assert.ok(!matchesPlayer(info, ['de', 'de', 'de'])); // different count
  assert.ok(!matchesPlayer(info, ['de', 'en', 'de', 'de'])); // different language
  assert.ok(!matchesPlayer(null, ['de']));
});

test('special codes (mis, qks, mul) match the remuxed "de" and show the real language', () => {
  // Das Erste via multicast vs. Init7 HLS (which labels every track "de")
  const multicast = [
    { lang: 'deu', purpose: null, codec: 'MP2' },
    { lang: 'mis', purpose: 'description', codec: 'MP2' },
    { lang: 'qks', purpose: 'clear', codec: 'MP2' },
    { lang: 'deu', purpose: null, codec: 'AC-3' },
  ];
  assert.ok(matchesPlayer(multicast, ['de', 'de', 'de', 'de']));
  assert.equal(labelText(trackLabel('de', multicast[1])), 'Deutsch · Audio description');
  assert.equal(labelText(trackLabel('de', multicast[2])), 'Deutsch · Clean audio');
  // arte: HLS reports "mis" itself for the description track
  assert.equal(labelText(trackLabel('mis', { lang: 'mis', purpose: 'description' })), 'MIS · Audio description');
  assert.equal(labelText(trackLabel('mul', { lang: 'mul', purpose: 'clear' })), 'Multilingual · Clean audio');
});
