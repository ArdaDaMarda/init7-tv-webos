import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildLineup, channels, filterChannels, idFromSrc, streamId } from '../src/app/js/channels.js';

const M3U = `#EXTM3U
#EXTINF:0 tvg-logo="https://logos/srf1.png" tvg-name="SRF1.ch" group-title="de", SRF 1
udp://@233.50.230.80:5000
#EXTINF:0 tvg-logo="https://logos/neo.png" tvg-name="ZDFneo" group-title="de", ZDFneo
udp://@233.50.230.26:5000
#EXTINF:0 tvg-logo="" tvg-name="x" group-title="fr", Télé, avec virgule
udp://@233.50.230.108:5000
#EXTINF:0 tvg-logo="" tvg-name="dup" group-title="de", SRF 1 duplicate
udp://@233.50.230.80:5000
`;

const api = (src, extra) => ({
  src,
  name: 'API ' + src,
  logo: 'https://logos/api.png',
  language: 'de',
  hls_src: 'https://api/live/?channel=' + src,
  has_hls: true,
  visible: true,
  langordernum: 1,
  ordernum: 1,
  ...extra,
});

test('idFromSrc strips scheme and @', () => {
  assert.equal(idFromSrc('udp://@233.50.230.80:5000'), '233.50.230.80:5000');
  assert.equal(idFromSrc('rtp://233.50.230.80:5000'), '233.50.230.80:5000');
  assert.equal(idFromSrc(undefined), '');
});

test('M3U order, names, groups and numbering', () => {
  const list = buildLineup(M3U, []);
  assert.deepEqual(
    list.map((c) => [c.num, c.id, c.name, c.group]),
    [
      [1, '233.50.230.80:5000', 'SRF 1', 'de'],
      [2, '233.50.230.26:5000', 'ZDFneo', 'de'],
      [3, '233.50.230.108:5000', 'Télé, avec virgule', 'fr'],
    ],
  );
  assert.equal(list[0].logo, 'https://logos/srf1.png');
});

test('HLS URLs are joined by multicast address; others stay multicast-only', () => {
  const list = buildLineup(M3U, [api('udp://@233.50.230.80:5000')]);
  assert.equal(list[0].hls, 'https://api/live/?channel=udp://@233.50.230.80:5000');
  assert.equal(list[1].hls, null);
});

test('channels without usable HLS are ignored from the API side', () => {
  const list = buildLineup(M3U, [
    api('udp://@233.50.230.26:5000', { has_hls: false }),
    api('udp://@233.50.230.108:5000', { visible: false }),
  ]);
  assert.ok(list.every((c) => c.hls === null));
});

test('API channels missing from the M3U are appended', () => {
  const list = buildLineup(M3U, [api('udp://@233.50.230.99:5000', { name: 'Only API', language: 'it' })]);
  assert.equal(list.length, 4);
  assert.deepEqual([list[3].num, list[3].name, list[3].group], [4, 'Only API', 'it']);
});

test('without an M3U the lineup falls back to the API channels, sorted', () => {
  const list = buildLineup('', [
    api('udp://@1.1.1.2:5000', { name: 'B', langordernum: 2 }),
    api('udp://@1.1.1.1:5000', { name: 'A', langordernum: 1 }),
  ]);
  assert.deepEqual(
    list.map((c) => c.name),
    ['A', 'B'],
  );
});

// As Init7 publishes them, including the stray quote before tvg-name.
const FHD = {
  mc: `#EXTM3U
#EXTINF:0 tvg-logo="https://logos/fhd.png" "tvg-name="SRF1.ch" tvg-chno="1108" group-title="Deutsch", SRF 1 FHD
udp://@233.50.230.1:5000
#EXTINF:0 tvg-logo="" "tvg-name="Unknown.ch" group-title="Deutsch", Not in the lineup
udp://@233.50.230.2:5000
`,
  hls: `#EXTM3U
#EXTINF:0 tvg-logo="https://logos/fhd.png" "tvg-name="SRF1.ch" tvg-chno="1108" group-title="Deutsch", SRF 1 FHD
https://fhd/api/live/?channel=srf1
`,
};

test('Full HD lists replace the stream of the matching channel, keeping its id, name and number', () => {
  const list = buildLineup(M3U, [api('udp://@233.50.230.80:5000')], FHD);
  assert.equal(list.length, 3);
  const srf1 = list[0];
  assert.deepEqual([srf1.num, srf1.id, srf1.name], [1, '233.50.230.80:5000', 'SRF 1']);
  assert.equal(srf1.hls, 'https://fhd/api/live/?channel=srf1');
  assert.equal(srf1.stream, '233.50.230.1:5000');
  assert.equal(srf1.fhd, true);
  assert.equal(streamId(srf1), '233.50.230.1:5000');
  // Other channels are untouched.
  assert.equal(list[1].stream, undefined);
  assert.equal(list[1].fhd, undefined);
  assert.equal(streamId(list[1]), '233.50.230.26:5000');
});

test('a missing Full HD list leaves the channels as they are', () => {
  const list = buildLineup(M3U, [api('udp://@233.50.230.80:5000')], { mc: '', hls: FHD.hls });
  assert.equal(list[0].hls, 'https://fhd/api/live/?channel=srf1');
  assert.equal(list[0].fhd, true);
  assert.equal(streamId(list[0]), '233.50.230.80:5000');
  assert.deepEqual(buildLineup(M3U, []), buildLineup(M3U, [], {}));
});

test('non-German langOrder moves that language group to the front and renumbers', () => {
  const m3u = `#EXTM3U
#EXTINF:0 tvg-logo="" tvg-name="SRF1.ch" group-title="de", SRF 1
udp://@233.50.230.80:5000
#EXTINF:0 tvg-logo="" tvg-name="TF1" group-title="fr", TF1
udp://@233.50.230.101:5000
#EXTINF:0 tvg-logo="" tvg-name="RTS1" group-title="fr", RTS 1
udp://@233.50.230.102:5000
#EXTINF:0 tvg-logo="" tvg-name="RSI1" group-title="it", RSI LA 1
udp://@233.50.230.103:5000
`;
  const apiList = [
    api('udp://@233.50.230.102:5000', { language: 'fr', langordernum: 1 }),
    api('udp://@233.50.230.101:5000', { language: 'fr', langordernum: 2 }),
  ];
  const fr = buildLineup(m3u, apiList, {}, 'fr');
  assert.deepEqual(
    fr.map((c) => [c.num, c.name]),
    [
      [1, 'RTS 1'],
      [2, 'TF1'],
      [3, 'SRF 1'],
      [4, 'RSI LA 1'],
    ],
  );
  const it = buildLineup(m3u, apiList, {}, 'it');
  assert.equal(it[0].name, 'RSI LA 1');
  assert.equal(it[0].num, 1);
});

test('filterChannels filters by favourites, language groups, and world', () => {
  const list = [
    { id: '1', num: 1, name: 'SRF 1', group: 'de' },
    { id: '2', num: 2, name: 'RTS 1', group: 'fr' },
    { id: '3', num: 3, name: 'TRT', group: 'tr' },
  ];
  channels.set(list);
  assert.equal(filterChannels('all').length, 3);
  assert.deepEqual(
    filterChannels('fr').map((c) => c.id),
    ['2'],
  );
  assert.deepEqual(
    filterChannels('world').map((c) => c.id),
    ['3'],
  );
});
