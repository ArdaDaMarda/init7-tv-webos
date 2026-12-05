// The player's audio-track fallback, with a minimal fake of the <video> element and the relay service.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const listeners = {};
const video = {
  firstChild: null,
  audioTracks: [],
  currentTime: 0,
  addEventListener: (type, fn) => (listeners[type] = fn),
  appendChild: (el) => (video.firstChild = el),
  removeChild: () => (video.firstChild = null),
  removeAttribute() {},
  pause() {},
  loads: 0,
  load: () => video.loads++,
  play: () => Promise.resolve(),
};
const fire = (type) => listeners[type]();
const src = () => (video.firstChild ? video.firstChild.src : null);
const settle = () => new Promise((r) => setImmediate(r)); // lets the relay's promise callbacks run

globalThis.window = globalThis;
globalThis.document = { hidden: false, getElementById: () => video, createElement: () => ({}) };
// The relay service answers its "start" call at once.
globalThis.PalmServiceBridge = class {
  call() {
    this.onservicecallback(JSON.stringify({ returnValue: true, port: 8077 }));
  }
};
let infoResponse = () => ({ audio: null });
globalThis.fetch = async (url) => ({ json: async () => infoResponse(url) }); // configurable track descriptions

test('a single-track stream that fails twice falls back to the default track', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { actions } = await import('../src/app/js/actions.js');
  const { player } = await import('../src/app/js/player.js');
  const { settings } = await import('../src/app/js/settings.js');
  const toasts = [];
  actions.toast = (msg) => toasts.push(msg);
  settings.set('audioLang', 'en');
  const ch = { id: '233.50.230.1:5000', hls: 'https://api.tv.init7.net/ch/index.m3u8' };
  const filtered = 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch.hls);

  // The channel starts as plain HLS; the remembered language is track 2, which comes from the relay.
  player.play(ch);
  assert.equal(src(), ch.hls);
  video.audioTracks = [{ language: 'de' }, { language: 'en' }];
  fire('playing');
  await settle();
  assert.equal(src(), filtered);

  // First failure: the same stream is tried again.
  fire('error');
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(src(), filtered);
  assert.deepEqual(toasts, []);

  // Second failure: back to the plain stream, and it stays there.
  fire('error');
  assert.equal(toasts.length, 1);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(src(), ch.hls);
  fire('playing');
  await settle();
  assert.equal(src(), ch.hls);
  assert.equal(player.audioInfo().index, 1);

  // A later reload of the plain stream doesn't go back to the failing track by itself.
  fire('error');
  t.mock.timers.tick(1000);
  await settle();
  fire('playing');
  await settle();
  assert.equal(src(), ch.hls);

  // Choosing the track by hand tries it again.
  player.selectAudio(1);
  await settle();
  assert.equal(src(), filtered);
  fire('playing');
  assert.equal(player.audioInfo().index, 2);
});

test('a retry leaves the player empty until the stream is attached again, HLS too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { player } = await import('../src/app/js/player.js');
  const ch = { id: '233.50.230.5:5000', hls: 'https://api.tv.init7.net/ch5/index.m3u8' };
  player.play(ch);
  assert.equal(src(), ch.hls);

  const loads = video.loads;
  fire('error');
  assert.equal(src(), null);
  assert.equal(video.loads - loads, 1);
  t.mock.timers.tick(999);
  assert.equal(src(), null);
  t.mock.timers.tick(1);
  assert.equal(src(), ch.hls);
});

test('relay streams start after an empty load, with the low-buffer media option; HLS keeps its type', async () => {
  const { player } = await import('../src/app/js/player.js');
  const type = () => video.firstChild && video.firstChild.type;
  player.play({ id: '233.50.230.3:5000', hls: 'https://api.tv.init7.net/ch3/index.m3u8' });
  assert.equal(type(), 'application/vnd.apple.mpegurl');

  const loads = video.loads;
  player.play({ id: '233.50.230.4:5000', hls: null });
  await settle();
  assert.equal(video.loads - loads, 2); // the player is emptied before the stream, even with the relay running
  assert.match(type(), /^video\/mp2t;mediaOption=/);
  const option = JSON.parse(decodeURIComponent(type().split('mediaOption=')[1]));
  assert.deepEqual(option.option.bufferControl, { userBufferCtrl: true, bufferingMinTime: 0 });
});

test('the start log records how a stream started and how long it took', async () => {
  const { player } = await import('../src/app/js/player.js');
  const ch = { id: '233.50.230.2:5000', hls: null }; // multicast only: plays through the relay
  player.play(ch);
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.2:5000');
  video.audioTracks = [];
  video.currentTime = 10;
  fire('playing');
  const entry = player.startLog[player.startLog.length - 1];
  assert.equal(entry.kind, 'tune');
  assert.equal(entry.channel, ch.id);
  assert.equal(entry.via, 'relay');
  assert.equal(entry.url, src());
  assert.ok(entry.attachMs >= 0 && entry.playingMs >= entry.attachMs);
  // `playing` comes with the first frame; the start counts once the clock runs.
  fire('timeupdate');
  assert.equal(entry.runningMs, null);
  video.currentTime = 10.5;
  fire('timeupdate');
  assert.ok(entry.runningMs >= entry.playingMs);

  player.reload();
  await settle();
  assert.equal(player.startLog[player.startLog.length - 1].kind, 'reload');
  assert.equal(player.startLog[player.startLog.length - 1].playingMs, null); // not playing yet
});

test('remembered audio language matches across ISO 639-1 (HLS) and ISO 639-2 (multicast) codes', async () => {
  const { player } = await import('../src/app/js/player.js');
  const { settings } = await import('../src/app/js/settings.js');
  settings.set('audioLang', 'en');
  infoResponse = () => ({
    audio: [
      { pid: 201, codec: 'MP2', lang: 'deu', purpose: null, channels: null },
      { pid: 202, codec: 'MP2', lang: 'eng', purpose: null, channels: null },
    ],
  });
  // Multicast channel reporting 3-letter DVB codes while preference was saved as 2-letter "en".
  const mc = { id: '233.50.230.11:5000', hls: null };
  player.play(mc);
  await settle();
  video.audioTracks = [{ language: 'deu' }, { language: 'eng' }];
  fire('playing');
  await settle();
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.11:5000?audio=202');

  // Reverse: preference saved as "fra" matches an HLS channel reporting "fr".
  settings.set('audioLang', 'fra');
  infoResponse = () => ({ audio: null });
  const hls = { id: '233.50.230.12:5000', hls: 'https://api.tv.init7.net/ch12/index.m3u8' };
  player.play(hls);
  video.audioTracks = [{ language: 'de' }, { language: 'fr' }];
  fire('playing');
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(hls.hls));
});

test('selecting a purpose or special-code track does not overwrite the remembered audio language', async () => {
  const { player } = await import('../src/app/js/player.js');
  const { settings } = await import('../src/app/js/settings.js');
  settings.set('audioLang', 'en');
  infoResponse = () => ({
    audio: [
      { pid: 301, codec: 'MP2', lang: 'deu', purpose: null, channels: null },
      { pid: 302, codec: 'MP2', lang: 'deu', purpose: 'description', channels: null },
      { pid: 303, codec: 'MP2', lang: 'qks', purpose: 'clear', channels: null },
    ],
  });
  const ch = { id: '233.50.230.13:5000', hls: 'https://api.tv.init7.net/ch13/index.m3u8' };
  player.play(ch);
  video.audioTracks = [{ language: 'de' }, { language: 'de' }, { language: 'de' }];
  fire('playing');
  await settle();
  await settle();

  // Audio description ("deu" with purpose) and clean audio ("qks") must not replace "en".
  player.selectAudio(1);
  assert.equal(settings.get('audioLang'), 'en');
  player.selectAudio(2);
  assert.equal(settings.get('audioLang'), 'en');

  // Special code reported directly by the player without trackInfo must not replace "en".
  infoResponse = () => ({ audio: null });
  const ch2 = { id: '233.50.230.14:5000', hls: 'https://api.tv.init7.net/ch14/index.m3u8' };
  player.play(ch2);
  video.audioTracks = [{ language: 'de' }, { language: 'mis' }, { language: 'fr' }];
  fire('playing');
  await settle();
  player.selectAudio(1);
  assert.equal(settings.get('audioLang'), 'en');

  // A normal language track still updates the remembered preference.
  player.selectAudio(2);
  assert.equal(settings.get('audioLang'), 'fr');
});

test('stall watchdog always allows a full 4 ticks after attach even when currentTime stays 0', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const savedListeners = { ...listeners };
  try {
    // Fresh module instance so its top-level setInterval registers on this test's mocked timers.
    const { player } = await import('../src/app/js/player.js?watchdog');
    const ch1 = { id: '233.50.230.21:5000', hls: 'https://api.tv.init7.net/ch21/index.m3u8' };
    const ch2 = { id: '233.50.230.22:5000', hls: 'https://api.tv.init7.net/ch22/index.m3u8' };

    video.currentTime = 0;
    player.play(ch1);
    // Two ticks leave lastTime = 0 on ch1.
    t.mock.timers.tick(6000);
    assert.equal(src(), ch1.hls);

    // Tune to ch2 while currentTime is still 0: attach() must reset lastTime so ch2 gets 4 full ticks.
    player.play(ch2);
    assert.equal(src(), ch2.hls);
    t.mock.timers.tick(9000); // tick 1 sees 0 !== -1 (sets lastTime = 0), ticks 2 & 3 reach stuckTicks = 2
    assert.equal(src(), ch2.hls);
    t.mock.timers.tick(6000); // ticks 4 & 5 reach stuckTicks = 4 -> triggers retry (empties player)
    assert.equal(src(), null);
  } finally {
    Object.assign(listeners, savedListeners);
  }
});

test('applyPreferredAudio switches tracks via relay and streamInfo/onState report metadata', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { player } = await import('../src/app/js/player.js');
  const { settings } = await import('../src/app/js/settings.js');
  settings.set('audioLang', '');
  infoResponse = () => ({
    audio: [
      { pid: 503, codec: 'AC-3', lang: 'deu', purpose: null, channels: '5.1' },
      { pid: 504, codec: 'AC-3', lang: 'eng', purpose: null, channels: '5.1' },
    ],
  });
  const states = [];
  player.onState = (s, detail) => states.push({ s, detail });

  const ch = {
    id: '233.50.230.80:5000',
    stream: '233.50.230.91:5000',
    fhd: true,
    hls: 'https://api.tv.init7.net/srf1/index.m3u8',
  };
  player.play(ch);
  video.audioTracks = [{ language: 'de' }, { language: 'en' }];
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.currentTime = 1;
  fire('playing');
  video.currentTime = 1.5;
  fire('timeupdate');
  await settle();
  await settle();

  const info1 = player.streamInfo();
  assert.equal(info1.via, 'hls');
  assert.equal(info1.fhd, true);
  assert.equal(info1.width, 1920);
  assert.equal(info1.height, 1080);
  assert.equal(info1.stream, '233.50.230.91:5000');
  assert.equal(info1.audio, 'Deutsch · Dolby Digital 5.1');
  assert.ok(info1.runningMs >= 0);

  // Changing Preferred audio in Settings switches the running channel via the relay.
  settings.set('audioLang', 'en');
  player.applyPreferredAudio();
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch.hls));
  fire('playing');
  assert.equal(player.streamInfo().via, 'relay-hls');
  assert.equal(player.audioInfo().index, 2);

  // Setting back to Channel default reloads track 0 (plain HLS).
  settings.set('audioLang', '');
  player.applyPreferredAudio();
  await settle();
  assert.equal(src(), ch.hls);
  fire('playing');
  assert.equal(player.audioInfo().index, 1);

  // Consecutive retries pass incrementing retry counts in onState detail.
  fire('error');
  t.mock.timers.tick(1000);
  fire('error');
  const retryEvents = states.filter((e) => e.s === 'retry');
  assert.equal(retryEvents[0].detail.retries, 1);
  assert.equal(retryEvents[1].detail.retries, 2);
  assert.equal(retryEvents[1].detail.reason, 'error');
});

test('when no audioLang is set, skips track 0 NAR audio description in favour of the main track, and notifies on metadata/runningMs', async () => {
  const { player } = await import('../src/app/js/player.js');
  const { settings } = await import('../src/app/js/settings.js');
  settings.set('audioLang', '');
  infoResponse = () => ({ audio: null });
  let trackNotices = 0;
  player.onTracks = () => trackNotices++;

  const ch4 = { id: '233.50.230.159:5000', hls: 'https://api.tv.init7.net/ch4/index.m3u8' };
  player.play(ch4);
  video.audioTracks = [{ language: 'NAR' }, { language: 'eng' }];
  video.currentTime = 5;
  fire('playing');
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch4.hls));
  fire('playing'); // starts the filtered relay stream (sets playingMs and runBase)

  const before = trackNotices;
  fire('loadedmetadata');
  assert.equal(trackNotices, before + 1);
  video.currentTime = 5.5;
  fire('timeupdate');
  assert.equal(trackNotices, before + 2);
});
