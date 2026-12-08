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
  const toasts = [];
  actions.toast = (msg) => toasts.push(msg);
  const ch = { id: '233.50.230.1:5000', hls: 'https://api.tv.init7.net/ch/index.m3u8' };
  const filtered = 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch.hls);

  // The channel starts as plain HLS; choosing track 2 loads it through the relay.
  player.play(ch);
  assert.equal(src(), ch.hls);
  video.audioTracks = [{ language: 'de' }, { language: 'en' }];
  fire('playing');
  await settle();
  player.selectAudio(1);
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

test('audio selection stays on the current channel across reload/resume and resets on channel change', async () => {
  const { player } = await import('../src/app/js/player.js');
  infoResponse = () => ({ audio: null });
  const ch1 = { id: '233.50.230.11:5000', hls: 'https://api.tv.init7.net/ch11/index.m3u8' };
  const ch2 = { id: '233.50.230.12:5000', hls: 'https://api.tv.init7.net/ch12/index.m3u8' };
  const filtered1 = 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch1.hls);

  player.play(ch1);
  video.audioTracks = [{ language: 'de' }, { language: 'fr' }];
  fire('playing');
  await settle();
  player.selectAudio(1);
  await settle();
  assert.equal(src(), filtered1);
  fire('playing');
  assert.equal(player.audioInfo().index, 2);

  // Reloading or suspending/resuming the same channel keeps track 2.
  player.reload();
  await settle();
  assert.equal(src(), filtered1);
  fire('playing');
  player.suspend();
  player.resume();
  await settle();
  assert.equal(src(), filtered1);

  // Tuning to a different channel always starts on that channel's default track (no cross-channel memory).
  player.play(ch2);
  assert.equal(src(), ch2.hls);
  video.audioTracks = [{ language: 'de' }, { language: 'fr' }];
  fire('playing');
  await settle();
  assert.equal(src(), ch2.hls);
  assert.equal(player.audioInfo().index, 1);
});

test('a desktop browser (no relay) switches audio in the player instead of reloading', async () => {
  const { player } = await import('../src/app/js/player.js');
  const bridge = globalThis.PalmServiceBridge;
  delete globalThis.PalmServiceBridge;
  try {
    const ch = { id: '233.50.230.13:5000', hls: 'https://api.tv.init7.net/ch13/index.m3u8' };
    player.play(ch);
    video.audioTracks = [
      { language: 'de', enabled: true },
      { language: 'fr', enabled: false },
    ];
    fire('playing');
    await settle();

    const loads = video.loads;
    player.selectAudio(1);
    await settle();
    assert.equal(src(), ch.hls);
    assert.equal(video.loads, loads);
    assert.deepEqual(
      video.audioTracks.map((t) => t.enabled),
      [false, true],
    );
    assert.equal(player.audioInfo().index, 2);

    // A reload that reports fewer tracks clamps the choice instead of disabling every track.
    player.reload();
    video.audioTracks = [{ language: 'de', enabled: true }];
    fire('playing');
    await settle();
    assert.equal(video.audioTracks[0].enabled, true);
    assert.equal(player.audioInfo().index, 1);
  } finally {
    globalThis.PalmServiceBridge = bridge;
  }
});

test('stall watchdog always allows a full 4 ticks after attach even when currentTime stays 0', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const savedListeners = { ...listeners };
  try {
    // Fresh module instance so its top-level setInterval registers on this test's mocked timers.
    const { player } = await import('../src/app/js/player.js?watchdog');
    const ch1 = { id: '233.50.230.21:5000', hls: null };
    const ch2 = { id: '233.50.230.22:5000', hls: null };

    video.currentTime = 0;
    player.play(ch1);
    await settle();
    // Two ticks leave lastTime = 0 on ch1.
    t.mock.timers.tick(6000);
    assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.21:5000');

    // Tune to ch2 while currentTime is still 0: attach() must reset lastTime so ch2 gets 4 full ticks.
    player.play(ch2);
    await settle();
    assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.22:5000');
    t.mock.timers.tick(9000); // tick 1 sees 0 !== -1 (sets lastTime = 0), ticks 2 & 3 reach stuckTicks = 2
    assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.22:5000');
    t.mock.timers.tick(6000); // ticks 4 & 5 reach stuckTicks = 4 -> triggers retry (empties player)
    assert.equal(src(), null);
  } finally {
    Object.assign(listeners, savedListeners);
  }
});

test('streamInfo and onState report resolution, codec, delivery and retry counts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { player } = await import('../src/app/js/player.js');
  infoResponse = () => ({
    video: { pid: 501, codec: 'HEVC' },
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
  assert.equal(info1.videoCodec, 'HEVC');
  assert.equal(info1.stream, '233.50.230.91:5000');
  assert.equal(info1.audio, 'Deutsch · Dolby Digital 5.1');
  assert.ok(info1.runningMs >= 0);

  // Switching audio track updates delivery to relay-hls; switching back returns to plain HLS.
  player.selectAudio(1);
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch.hls));
  fire('playing');
  assert.equal(player.streamInfo().via, 'relay-hls');
  assert.equal(player.audioInfo().index, 2);

  player.selectAudio(0);
  await settle();
  assert.equal(src(), ch.hls);
  fire('playing');
  assert.equal(player.audioInfo().index, 1);

  // 1st HLS error retries HLS; 2nd consecutive HLS error triggers fallback to multicast.
  fire('error');
  assert.equal(states[states.length - 1].s, 'retry');
  assert.equal(states[states.length - 1].detail.retries, 1);
  t.mock.timers.tick(1000);
  fire('error');
  assert.equal(states[states.length - 1].s, 'fallback');
  assert.equal(states[states.length - 1].detail.reason, 'error');
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.91:5000');
  assert.equal(player.streamInfo().via, 'relay-fallback');

  // On a multicast-only channel, consecutive errors emit incrementing retry counts.
  const mcCh = { id: '233.50.230.92:5000', hls: null };
  player.play(mcCh);
  await settle();
  states.length = 0;
  fire('error');
  t.mock.timers.tick(1000);
  await settle();
  fire('error');
  const retryEvents = states.filter((e) => e.s === 'retry');
  assert.equal(retryEvents[0].detail.retries, 1);
  assert.equal(retryEvents[1].detail.retries, 2);
  assert.equal(retryEvents[1].detail.reason, 'error');
});

test('skips track 0 NAR audio description in favour of the main track, and notifies on metadata/runningMs', async () => {
  const { player } = await import('../src/app/js/player.js');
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

  // Single-audio channel still fetches PMT info to populate videoCodec (e.g. MPEG-2 SD).
  infoResponse = () => ({
    video: { pid: 255, codec: 'MPEG-2' },
    audio: [{ pid: 256, codec: 'MP2', lang: 'deu', purpose: null, channels: null }],
  });
  const rtl = { id: '233.50.230.160:5000', hls: 'https://api.tv.init7.net/rtl/index.m3u8' };
  player.play(rtl);
  video.audioTracks = [{ language: 'de' }];
  video.videoWidth = 720;
  video.videoHeight = 576;
  fire('playing');
  await settle();
  await settle();
  assert.equal(player.streamInfo().videoCodec, 'MPEG-2');
  assert.equal(player.streamInfo().audio, 'Deutsch · MP2');
});

test('stalled HLS falls back to multicast for 30 min, resets on manual reload, and backs out if multicast fails', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const savedListeners = { ...listeners };
  try {
    const { actions } = await import('../src/app/js/actions.js');
    const { player } = await import('../src/app/js/player.js?hlsfallback');
    const toasts = [];
    const states = [];
    actions.toast = (msg) => toasts.push(msg);
    player.onState = (s, detail) => states.push({ s, detail });

    const pro7 = { id: '233.50.230.10:5000', hls: 'https://api.tv.init7.net/pro7/index.m3u8' };
    const other = { id: '233.50.230.6:5000', hls: 'https://api.tv.init7.net/ard/index.m3u8' };

    // 1. HLS freezes on frame 1 -> 2 stuck ticks (~9 s) trigger fallback to multicast.
    video.currentTime = 11.86;
    player.play(pro7);
    assert.equal(src(), pro7.hls);
    t.mock.timers.tick(6000); // tick 1 records 11.86, tick 2 reaches stuckTicks = 1
    assert.equal(src(), pro7.hls);
    t.mock.timers.tick(3000); // tick 3 reaches stuckTicks = 2 -> fallback
    assert.equal(src(), null);
    assert.deepEqual(states[states.length - 1], { s: 'fallback', detail: { reason: 'stalled' } });
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.10:5000');
    assert.equal(player.streamInfo().via, 'relay-fallback');

    // Multicast advances -> commits 30-min fallback and shows one toast.
    video.currentTime = 0;
    fire('playing');
    video.currentTime = 0.5;
    fire('timeupdate');
    assert.deepEqual(toasts, ['Switched to multicast for 30 min']);

    // 2. Zapping away and back within 30 min starts directly on multicast with no repeat toast.
    player.play(other);
    assert.equal(src(), other.hls);
    player.play(pro7);
    await settle();
    assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.10:5000');
    assert.equal(player.streamInfo().via, 'relay-fallback');
    assert.equal(toasts.length, 1);

    // 3. Manual reload clears the 30-min fallback and retries HLS.
    player.reload();
    assert.equal(src(), pro7.hls);

    // 4. Re-trigger fallback, let 30 min expire -> tuning back returns to HLS.
    video.currentTime = 12;
    t.mock.timers.tick(9000);
    t.mock.timers.tick(1000);
    await settle();
    video.currentTime = 0;
    fire('playing');
    video.currentTime = 0.5;
    fire('timeupdate');
    t.mock.timers.tick(30 * 60000 + 1);
    player.play(other);
    player.play(pro7);
    assert.equal(src(), pro7.hls);

    // 5. If multicast itself fails before playback moves (e.g. Wi-Fi without IGMP), return to HLS and don't bounce.
    const chWifi = { id: '233.50.230.5:5000', hls: 'https://api.tv.init7.net/3plus/index.m3u8' };
    player.play(chWifi);
    video.currentTime = 5;
    t.mock.timers.tick(9000); // stalls -> tries multicast
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.5:5000');
    fire('error'); // multicast fails before moving -> falls back to HLS
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(src(), chWifi.hls);
    // Subsequent HLS errors stay on HLS rather than bouncing back to broken multicast.
    fire('error');
    t.mock.timers.tick(2000);
    await settle();
    assert.equal(src(), chWifi.hls);
  } finally {
    Object.assign(listeners, savedListeners);
  }
});

test('multicast-only channel with 0 UDP packets after 6 s reports no-multicast and keeps it across retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { player } = await import('../src/app/js/player.js');
  const states = [];
  player.onState = (s, detail) => states.push({ s, detail });
  infoResponse = (url) =>
    url.endsWith('/stats')
      ? { feeds: [{ channel: '233.50.230.17:5000', packets: 0 }], lastError: null }
      : { audio: null };

  const mcOnly = { id: '233.50.230.17:5000', hls: null };
  player.play(mcOnly);
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.17:5000');

  // After 6 s with 0 UDP packets, player emits 'no-multicast'.
  t.mock.timers.tick(6000);
  await settle();
  await settle();
  assert.equal(states[states.length - 1].s, 'no-multicast');

  // Subsequent retry keeps noMulticast: true so the IGMP hint stays visible.
  fire('error');
  assert.equal(states[states.length - 1].s, 'retry');
  assert.equal(states[states.length - 1].detail.noMulticast, true);

  // Once playback starts, noMulticast clears cleanly.
  t.mock.timers.tick(1000);
  await settle();
  fire('playing');
  assert.equal(states[states.length - 1].s, 'playing');
  fire('error');
  assert.equal(states[states.length - 1].detail.noMulticast, false);
});

test('multicast-only channel switches audio by track index (?track=n) without waiting for /info', async () => {
  const { player } = await import('../src/app/js/player.js');
  infoResponse = () => ({ audio: null }); // /info has no PIDs at all
  const mc = { id: '233.50.230.26:5000', hls: null };

  player.play(mc);
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.26:5000');

  video.audioTracks = [{ language: 'de' }, { language: 'en' }];
  fire('playing');
  await settle();

  player.selectAudio(1);
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.26:5000?track=1');
  fire('playing');
  assert.equal(player.audioInfo().index, 2);

  player.selectAudio(0);
  await settle();
  assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.26:5000');
});
