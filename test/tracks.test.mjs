import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { cachedPmtInfo, fetchPmtInfo, labelText, matchesPlayer, trackLabel } from '../src/app/js/tracks.js';

const require = createRequire(import.meta.url);
const { createPmtScanner, parsePmt, crc32, createAudioFilter, rewritePmt } = require('../src/service/relay-core.js');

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
  const len = body.length + 4;
  const head = Buffer.concat([Buffer.from([tableId, 0xb0 | (len >> 8), len & 0xff]), body]);
  const c = crc32(head);
  return Buffer.concat([head, Buffer.from([c >>> 24, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff])]);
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
const supplementary = (editorial, lang) =>
  lang
    ? Buffer.concat([Buffer.from([0x7f, 5, 0x06, 0x81 | (editorial << 2)]), Buffer.from(lang, 'latin1')])
    : Buffer.from([0x7f, 2, 0x06, 0x80 | (editorial << 2)]);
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
    parsePmt(out).audio.map((s) => [s.pid, s.purpose]),
    [[274, 'description']],
  );
  // a CRC over a section including its CRC is 0 for CRC-32/MPEG-2
  const pmtPayload = out.subarray(188 + 5);
  const sectionLen = 3 + (((pmtPayload[1] & 0x0f) << 8) | pmtPayload[2]);
  assert.equal(crc32(pmtPayload.subarray(0, sectionLen)), 0);
  // later chunks: the filter remembers which PIDs to drop
  assert.deepEqual(pidsOf(filter(Buffer.concat([dataPacket(273, 1), dataPacket(274, 1)]))), [274]);
  // a chunk with nothing to drop comes back as itself, not a copy; kept runs around a drop stay in order
  const video = Buffer.concat([272, 274, 302, 272].map((pid) => dataPacket(pid, 2)));
  const same = filter(video);
  assert.equal(same.buffer, video.buffer);
  assert.equal(same.length, video.length);
  const mixed = Buffer.concat([
    dataPacket(272, 3),
    dataPacket(274, 3),
    dataPacket(273, 3),
    dataPacket(302, 3),
    dataPacket(275, 3),
  ]);
  assert.deepEqual(pidsOf(filter(mixed)), [272, 274, 302]);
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
  assert.equal(parsePmt(out).audio.length, 4);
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
    parsePmt(Buffer.concat([dasErste.subarray(0, 188), out])).audio.map((s) => s.pid),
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
    parsePmt(full).audio.map((s) => [s.pid, s.lang]),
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
    parsePmt(out).audio.map((s) => s.pid),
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

test('a packet with an adaptation field only carries no table, even if bytes after it look like one', () => {
  const afOnly = Buffer.alloc(188, 0xff);
  afOnly[0] = 0x47;
  afOnly[1] = 0x40; // payload_unit_start, PID 0
  afOnly[2] = 0;
  afOnly[3] = 0x20; // adaptation field, no payload
  afOnly[4] = 0; // adaptation_field_length 0 (not as the standard asks: it should fill the packet)
  afOnly[5] = 0; // what would be the pointer_field
  pat.copy(afOnly, 6);
  const pmtPacket = packet(0x100, pmt([es(0x03, 273, [iso639('deu')])]));
  assert.equal(parsePmt(Buffer.concat([afOnly, pmtPacket])), null);
  assert.deepEqual(
    parsePmt(Buffer.concat([afOnly, packet(0, pat), pmtPacket])).audio.map((s) => s.pid),
    [273],
  );
});

test('rewritePmt ends a stream whose ES_info_length runs past the section at the CRC', () => {
  // The last stream says 64 bytes of descriptors but has 6: the CRC must not be copied into the stream loop.
  const tooLong = Buffer.concat([Buffer.from([0x03, 0xe1, 0x12, 0xf0, 64]), iso639('fra')]);
  const sec = pmt([es(0x1b, 272, []), es(0x03, 273, [iso639('deu')]), tooLong]);
  const { section: out, drop } = rewritePmt(sec, 274);
  assert.deepEqual([...drop], [273]);
  const removed = es(0x03, 273, [iso639('deu')]).length;
  assert.equal(out.length, sec.length - removed);
  assert.equal(crc32(out), 0);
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
    scan(pmt2).audio.map((s) => [s.pid, s.lang]),
    [
      [273, 'deu'],
      [274, 'eng'],
    ],
  );
});

test('parsePmt lists audio streams with purpose, codec and channels', () => {
  assert.deepEqual(parsePmt(dasErste).audio, [
    { pid: 273, codec: 'MP2', lang: 'deu', purpose: null, channels: null },
    { pid: 274, codec: 'MP2', lang: 'deu', purpose: 'description', channels: null },
    { pid: 275, codec: 'MP2', lang: 'deu', purpose: 'clear', channels: null },
    { pid: 283, codec: 'AC-3', lang: 'deu', purpose: null, channels: '5.1' },
  ]);
});

test('parsePmt extracts video codec (H.264, HEVC, MPEG-2) alongside audio tracks', () => {
  assert.deepEqual(parsePmt(dasErste).video, { pid: 272, codec: 'H.264' });
  const hevcSample = Buffer.concat([
    packet(0, pat),
    packet(0x100, pmt([es(0x24, 501, []), es(0x06, 503, [ac3(0x04), iso639('deu')])])),
  ]);
  assert.deepEqual(parsePmt(hevcSample).video, { pid: 501, codec: 'HEVC' });
  const mpeg2Sample = Buffer.concat([
    packet(0, pat),
    packet(0x100, pmt([es(0x02, 255, []), es(0x03, 256, [iso639('deu')])])),
  ]);
  assert.deepEqual(parsePmt(mpeg2Sample).video, { pid: 255, codec: 'MPEG-2' });
});

test('trackLabel combines language, purpose and codec; unknown codes stay visible', () => {
  const [main, ad, clear, dolby] = parsePmt(dasErste).audio;
  assert.deepEqual(trackLabel('de', main), { name: 'Deutsch', purpose: '', codec: 'MP2' });
  assert.equal(labelText(trackLabel('de', ad)), 'Deutsch · Audio description');
  assert.equal(labelText(trackLabel('de', clear)), 'Deutsch · Clean audio');
  assert.equal(trackLabel('de', dolby).codec, 'Dolby Digital 5.1');
  assert.deepEqual(trackLabel('mis', undefined), { name: 'MIS', purpose: '', codec: '' });
});

test('descriptions are only used when they line up with the player tracks', () => {
  const info = parsePmt(dasErste).audio;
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

test('0x7f supplementary language wins over 0x0a regardless of descriptor order; user-defined 0x17 is not guessed', () => {
  // ARD/arte D order: 0x7f (real language "deu") appears BEFORE 0x0a (legacy "mis" / "qks" / "mul").
  const ardLike = Buffer.concat([
    packet(0, pat),
    packet(
      0x100,
      pmt([
        es(0x03, 274, [supplementary(1, 'deu'), iso639('mis', 0)]),
        es(0x03, 275, [supplementary(2, 'deu'), iso639('qks', 2)]),
        es(0x03, 276, [supplementary(0x17, 'deu'), iso639('mul', 0)]),
      ]),
    ),
  ]);
  assert.deepEqual(
    parsePmt(ardLike).audio.map((s) => [s.pid, s.lang, s.purpose]),
    [
      [274, 'deu', 'description'],
      [275, 'deu', 'clear'],
      [276, 'deu', null],
    ],
  );
});

test('AC-3 component_type 0x00 is read as sent (mono), and NAR stays a language code that the app names', () => {
  const sample = Buffer.concat([
    packet(0, pat),
    packet(0x100, pmt([es(0x06, 987, [ac3(0x00), iso639('deu')]), es(0x03, 914, [iso639('NAR', 0)])])),
  ]);
  const [pro7Ac3, bbcNar] = parsePmt(sample).audio;
  assert.equal(pro7Ac3.codec, 'AC-3');
  assert.equal(pro7Ac3.channels, 'mono'); // as sent; the app shows only "5.1"
  assert.equal(pro7Ac3.purpose, null);
  assert.equal(trackLabel('deu', pro7Ac3).codec, 'Dolby Digital');
  assert.equal(bbcNar.lang, 'NAR');
  assert.equal(bbcNar.purpose, null); // no descriptor says so; the label comes from the code
  // trackLabel must not emit "Audio description · Audio description" when name is already "Audio description".
  assert.deepEqual(trackLabel('NAR', bbcNar), { name: 'Audio description', purpose: '', codec: 'MP2' });
  assert.equal(labelText(trackLabel('NAR', bbcNar)), 'Audio description');
});

test('corrupted PAT or PMT (bad CRC-32) is rejected until a valid table arrives', () => {
  const badPmt = Buffer.from(dasErste.subarray(188, 376));
  badPmt[20] ^= 0xff; // flip a byte inside the PMT section -> invalid CRC
  const scan = createPmtScanner();
  assert.equal(scan(dasErste.subarray(0, 188)), null); // valid PAT
  assert.equal(scan(badPmt), null); // bad PMT rejected
  const ok = scan(dasErste.subarray(188, 376));
  assert.equal(ok.audio.length, 4);

  // createAudioFilter also drops a bad PMT without marking ready, then rewrites the next valid PMT.
  const filter = createAudioFilter(274);
  const outBad = filter(Buffer.concat([dasErste.subarray(0, 188), badPmt, dataPacket(273)]));
  assert.deepEqual(pidsOf(outBad), [0]);
  const outOk = filter(Buffer.concat([dasErste.subarray(188, 376), dataPacket(273), dataPacket(274)]));
  assert.deepEqual(pidsOf(outOk), [0x100, 274]);
});

test('sameLang does not false-match unrelated 3-letter codes sharing a 2-letter prefix', () => {
  assert.ok(!matchesPlayer([{ lang: 'por' }], ['pol']));
  assert.ok(!matchesPlayer([{ lang: 'ger' }], ['geo']));
  assert.ok(matchesPlayer([{ lang: 'POR' }], ['pt']));
  assert.ok(matchesPlayer([{ lang: 'deu' }], ['de']));
});

test('fetchPmtInfo caches per source (/info or /hlsinfo) and negatively caches failures', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const prevWindow = globalThis.window;
  const prevBridge = globalThis.PalmServiceBridge;
  const prevFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.window = globalThis;
    globalThis.PalmServiceBridge = class {
      call() {
        this.onservicecallback(JSON.stringify({ returnValue: true, port: 8077 }));
      }
    };
    globalThis.fetch = async () => {
      calls++;
      return { json: async () => ({ audio: null, error: 'timeout' }) };
    };
    assert.equal(await fetchPmtInfo('233.50.230.250:5000'), null);
    assert.equal(await fetchPmtInfo('233.50.230.250:5000'), null);
    assert.equal(calls, 1, 'second call within FAIL_TTL uses cached null');
    t.mock.timers.tick(2 * 60000 + 1);
    assert.equal(await fetchPmtInfo('233.50.230.250:5000'), null);
    assert.equal(calls, 2, 'retries after FAIL_TTL expires');

    // HLS delivery reads /hlsinfo, cached apart from the multicast info of the same channel; both keep 30 min.
    const urls = [];
    globalThis.fetch = async (url) => {
      calls++;
      urls.push(url);
      const source = url.includes('/hlsinfo?') ? 'hls' : undefined;
      return { json: async () => ({ video: { pid: 256, codec: source ? 'HEVC' : 'H.264' }, audio: [], source }) };
    };
    const hlsUrl = 'https://api.tv.init7.net/live?c=1';
    const hlsInfo = await fetchPmtInfo('233.50.230.251:5000', hlsUrl);
    assert.equal(hlsInfo.video.codec, 'HEVC');
    assert.equal(hlsInfo.source, 'hls');
    assert.deepEqual(urls, ['http://127.0.0.1:8077/hlsinfo?url=' + encodeURIComponent(hlsUrl)]);
    assert.equal(cachedPmtInfo('233.50.230.251:5000', hlsUrl).video.codec, 'HEVC');
    assert.equal(cachedPmtInfo('233.50.230.251:5000'), null, 'multicast info is not taken from HLS');
    const mcInfo = await fetchPmtInfo('233.50.230.251:5000');
    assert.equal(mcInfo.video.codec, 'H.264');
    assert.equal(mcInfo.source, 'mc');
    assert.equal(urls[1], 'http://127.0.0.1:8077/info/233.50.230.251:5000');
    const callsAfterFirst = calls;
    t.mock.timers.tick(29 * 60000);
    await fetchPmtInfo('233.50.230.251:5000', hlsUrl);
    await fetchPmtInfo('233.50.230.251:5000');
    assert.equal(calls, callsAfterFirst, 'both cached within 30 min');
    t.mock.timers.tick(60000 + 1);
    await fetchPmtInfo('233.50.230.251:5000', hlsUrl);
    assert.equal(calls, callsAfterFirst + 1, 're-reads the playlist after 30 min');

    // Concurrent callers share one request.
    const shared = await Promise.all([fetchPmtInfo('233.50.230.252:5000'), fetchPmtInfo('233.50.230.252:5000')]);
    assert.equal(calls, callsAfterFirst + 2);
    assert.equal(shared[0], shared[1]);
  } finally {
    globalThis.window = prevWindow;
    globalThis.PalmServiceBridge = prevBridge;
    globalThis.fetch = prevFetch;
  }
});
