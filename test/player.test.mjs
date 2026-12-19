// The player's stream selection, retries and audio tracks, with a minimal fake of the <video> element and the relay service.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labelText } from '../src/app/js/tracks.js';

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
  assert.deepEqual(toasts, ['English not available on this stream, playing Deutsch']);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(src(), ch.hls);
  fire('playing');
  await settle();
  assert.equal(src(), ch.hls);
  assert.equal(player.audioInfo().index, 1);

  // A later reload of the plain stream doesn't go back to the failing track by itself. The first frame
  // (`playing`) doesn't reset the failure count, so this 3rd retry in a row waits 4 s.
  fire('error');
  t.mock.timers.tick(3999);
  assert.equal(src(), null);
  t.mock.timers.tick(1);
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

test('a reloaded lineup updates the playing channel without reloading it, unless its streams changed', async () => {
  const { player } = await import('../src/app/js/player.js');
  infoResponse = () => ({ audio: null });
  const ch = { num: 3, id: '233.50.230.13:5000', name: 'Old', hls: 'https://api.tv.init7.net/ch13/index.m3u8' };
  const filtered = 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch.hls);
  player.play(ch);
  video.audioTracks = [{ language: 'de' }, { language: 'fr' }];
  fire('playing');
  await settle();
  player.selectAudio(1);
  await settle();
  fire('playing');
  const loads = video.loads;

  // Same streams: number and name follow the lineup, the stream plays on.
  const fresh = { ...ch, num: 4, name: 'New' };
  player.refreshChannel(fresh);
  assert.equal(player.current(), fresh);
  assert.equal(video.loads, loads);
  // Choosing it from the list is the same channel: the chosen track stays.
  player.play(fresh);
  await settle();
  assert.equal(src(), filtered);

  // A changed stream or another channel is not taken over (start() tunes a changed stream anew).
  player.refreshChannel({ ...fresh, hls: 'https://api.tv.init7.net/other/index.m3u8' });
  player.refreshChannel({ ...fresh, stream: '233.50.230.1:5000' });
  player.refreshChannel({ ...fresh, id: '233.50.230.14:5000' });
  player.refreshChannel(null);
  assert.equal(player.current(), fresh);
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

  // HLS errors retry HLS, never multicast.
  fire('error');
  assert.equal(states[states.length - 1].s, 'retry');
  assert.equal(states[states.length - 1].detail.retries, 1);
  t.mock.timers.tick(1000);
  fire('error');
  assert.equal(states[states.length - 1].s, 'retry');
  assert.equal(states[states.length - 1].detail.retries, 2);
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(src(), ch.hls);
  assert.equal(player.streamInfo().via, 'hls');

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

test('stalled or failing HLS is retried on HLS and never switches to multicast', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const savedListeners = { ...listeners };
  try {
    // Fresh module instance so its top-level setInterval registers on this test's mocked timers.
    const { player } = await import('../src/app/js/player.js?hlsstall');
    const states = [];
    player.onState = (s) => states.push(s);
    const pro7 = { id: '233.50.230.10:5000', hls: 'https://api.tv.init7.net/pro7/index.m3u8' };

    // HLS frozen on frame 1: the watchdog waits the same 4 ticks (12 s) as on multicast.
    video.currentTime = 11.86;
    player.play(pro7);
    assert.equal(src(), pro7.hls);
    t.mock.timers.tick(12000); // tick 1 records 11.86, ticks 2-4 reach stuckTicks = 3
    assert.equal(src(), pro7.hls);
    t.mock.timers.tick(3000); // stuckTicks = 4 -> retry
    assert.equal(src(), null);
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(src(), pro7.hls);

    // Repeated errors keep retrying HLS.
    fire('error');
    t.mock.timers.tick(2000);
    await settle();
    assert.equal(src(), pro7.hls);
    fire('error');
    t.mock.timers.tick(4000);
    await settle();
    assert.equal(src(), pro7.hls);
    assert.equal(player.streamInfo().via, 'hls');
    assert.equal(states.includes('fallback'), false);
  } finally {
    Object.assign(listeners, savedListeners);
  }
});

test('a stream that freezes after its first frame backs off; 10 s of playback resets the count', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const savedListeners = { ...listeners };
  try {
    const { player } = await import('../src/app/js/player.js?freeze');
    const states = [];
    player.onState = (s, detail) => states.push({ s, detail });
    const ch = { id: '233.50.230.40:5000', hls: 'https://api.tv.init7.net/ch40/index.m3u8' };
    const lastRetry = () => states.filter((e) => e.s === 'retry').pop().detail;

    // Each cycle: first frame (`playing`), then the clock stands still for 4 ticks.
    video.currentTime = 50;
    player.play(ch);
    const freeze = async (delay) => {
      fire('playing');
      let waited = 0;
      while (src() && waited < 20000) {
        t.mock.timers.tick(1000);
        waited += 1000;
      }
      assert.equal(src(), null, 'stalled stream was emptied');
      assert.ok(waited >= 12000, 'after 4 stuck ticks, not before');
      t.mock.timers.tick(delay - 1);
      assert.equal(src(), null, 'still empty: backoff ' + delay + ' ms');
      t.mock.timers.tick(1);
      await settle();
      assert.equal(src(), ch.hls, 'retried on HLS');
    };
    await freeze(1000);
    assert.equal(lastRetry().retries, 1);
    await freeze(2000);
    await freeze(4000);
    assert.deepEqual(lastRetry(), {
      retries: 3,
      reason: 'stalled',
      noMulticast: false,
      noAv: false,
      transport: 'hls',
      otherTransport: true,
    });
    assert.equal(player.streamInfo().retries, 3);
    assert.equal(player.streamInfo().lastRetry.reason, 'stalled');

    // Plays for 10 s: the next failure starts the count again (1 s delay, attempt 1).
    fire('playing');
    for (let i = 1; i <= 10; i++) {
      video.currentTime = 50 + i;
      fire('timeupdate');
      t.mock.timers.tick(1000);
    }
    fire('error');
    assert.equal(lastRetry().retries, 1);
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(src(), ch.hls);
    assert.equal(player.streamInfo().retries, 4, 'stream info keeps the total for the channel');
  } finally {
    Object.assign(listeners, savedListeners);
  }
});

test('Prefer multicast plays HLS channels over multicast, is stored, and reloads keeping the track', async () => {
  const { player } = await import('../src/app/js/player.js');
  const { settings } = await import('../src/app/js/settings.js');
  const fetched = [];
  // Like Das Erste: multicast marks track 2 as clean audio ("qks"); Init7's HLS PMT calls it plain "deu".
  infoResponse = (url) => {
    fetched.push(url);
    const mc = url.includes('/info/');
    return {
      video: { pid: 501, codec: mc ? 'H.264' : 'HEVC' },
      audio: [
        { pid: 503, codec: 'MP2', lang: 'deu', purpose: null, channels: null },
        { pid: 504, codec: 'MP2', lang: mc ? 'qks' : 'deu', purpose: mc ? 'clear' : null, channels: null },
      ],
    };
  };
  const track2 = () => ({ lang: player.audioInfo().lang, label: labelText(player.audioTracks()[1].label) });
  const ch = { id: '233.50.230.30:5000', hls: 'https://api.tv.init7.net/ch30/index.m3u8' };
  const ch2 = { id: '233.50.230.31:5000', hls: 'https://api.tv.init7.net/ch31/index.m3u8' };
  const mcOnly = { id: '233.50.230.32:5000', hls: null };
  try {
    assert.equal(player.preferMulticast(), false);

    // Off: HLS, and the track info comes from the HLS playlist, not from multicast.
    player.play(ch);
    assert.equal(src(), ch.hls);
    video.audioTracks = [{ language: 'deu' }, { language: 'deu' }];
    fire('playing');
    await settle();
    await settle();
    assert.deepEqual(fetched, ['http://127.0.0.1:8077/hlsinfo?url=' + encodeURIComponent(ch.hls)]);
    assert.equal(player.audioTracks()[1].label.purpose, '');
    assert.equal(player.streamInfo().videoCodec, 'HEVC');
    player.selectAudio(1);
    await settle();
    assert.equal(src(), 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch.hls));
    fire('playing');

    // On: stored, and the current channel reloads over multicast with the same track.
    player.setPreferMulticast(true);
    assert.equal(settings.get('preferMulticast'), true);
    assert.equal(player.preferMulticast(), true);
    await settle();
    assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.30:5000?track=1');
    assert.equal(player.startLog[player.startLog.length - 1].kind, 'mode');
    // Nothing from the HLS stream is shown for the multicast one, not even while its info is loading.
    assert.equal(player.audioInfo(), null);
    assert.equal(player.streamInfo().videoCodec, null);
    assert.equal(player.streamInfo().retries, 0);
    assert.equal(player.streamInfo().lastRetry, null);
    fire('playing');
    await settle();
    await settle();
    assert.equal(fetched[fetched.length - 1], 'http://127.0.0.1:8077/info/233.50.230.30:5000');
    assert.equal(player.streamInfo().via, 'relay');
    assert.equal(player.audioInfo().index, 2);
    assert.deepEqual(track2(), { lang: 'qks', label: 'QKS · Clean audio' });
    assert.equal(player.streamInfo().videoCodec, 'H.264');

    // Back to HLS on the same channel: the clean-audio marking is gone again (the HLS PMT doesn't have it).
    player.setPreferMulticast(false);
    await settle();
    assert.equal(src(), 'http://127.0.0.1:8077/hls?track=1&url=' + encodeURIComponent(ch.hls));
    fire('playing'); // HLS info is cached: applied at once
    assert.deepEqual(track2(), { lang: 'deu', label: 'Deutsch' });
    assert.equal(player.streamInfo().videoCodec, 'HEVC');
    player.setPreferMulticast(true);
    await settle();
    fire('playing'); // multicast info is cached too
    assert.deepEqual(track2(), { lang: 'qks', label: 'QKS · Clean audio' });

    // Other HLS channels now start on multicast too.
    player.play(ch2);
    await settle();
    assert.equal(src(), 'http://127.0.0.1:8077/udp/233.50.230.31:5000');

    // On a multicast-only channel the setting changes nothing that plays: no reload.
    player.play(mcOnly);
    await settle();
    const loads = video.loads;
    player.setPreferMulticast(false);
    await settle();
    assert.equal(video.loads, loads);
    assert.equal(settings.get('preferMulticast'), false);

    // Off again: HLS channels play HLS.
    player.play(ch2);
    assert.equal(src(), ch2.hls);
  } finally {
    settings.set('preferMulticast', false);
  }
});

test('multicast with tables but no picture or sound for 6 s reports no-av and keeps it across retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { player } = await import('../src/app/js/player.js');
  const states = [];
  player.onState = (s, detail) => states.push({ s, detail });
  let feed = { channel: '233.50.230.18:5000', packets: 40, pmt: true, avAgoMs: null };
  infoResponse = (url) => (url.endsWith('/stats') ? { feeds: [feed], lastError: null } : { audio: null });

  const offAir = { id: '233.50.230.18:5000', hls: null };
  player.play(offAir);
  await settle();
  t.mock.timers.tick(6000);
  await settle();
  await settle();
  assert.equal(states[states.length - 1].s, 'no-av');

  // Retries keep the message: the channel, not the network, is the cause.
  fire('error');
  assert.equal(states[states.length - 1].s, 'retry');
  assert.equal(states[states.length - 1].detail.noAv, true);
  assert.equal(states[states.length - 1].detail.noMulticast, false);

  // Once playback starts, noAv clears.
  t.mock.timers.tick(1000);
  await settle();
  fire('playing');
  fire('error');
  assert.equal(states[states.length - 1].detail.noAv, false);

  // Picture or sound arrived lately, the PMT is still unknown, or an older relay without these fields: no message.
  for (const f of [
    { packets: 40, pmt: true, avAgoMs: 200 },
    { packets: 40, pmt: false, avAgoMs: null },
    { packets: 40 },
  ]) {
    feed = { channel: '233.50.230.18:5000', ...f };
    t.mock.timers.tick(15000);
    await settle();
    const n = states.length;
    t.mock.timers.tick(6000);
    await settle();
    await settle();
    assert.ok(!states.slice(n).some((x) => x.s === 'no-av'), 'no no-av for ' + JSON.stringify(f));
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

test('measure asks the transport that plays for the video and the playing track’s frame header', async () => {
  const { player } = await import('../src/app/js/player.js');
  player.setPreferMulticast(false);
  const fetched = [];
  const mp2 = { format: 'MP2', layout: 'stereo', kbps: 256, hz: 48000 };
  const ac3 = { format: 'AC-3', layout: '2.0', kbps: 384, hz: 48000 };
  const vid = { codec: 'H.264', width: 1920, height: 1080, scan: 'interlaced', fps: 25 };
  infoResponse = (url) => {
    fetched.push(url);
    if (url.includes('/measure/')) return { video: vid, audio: [mp2, ac3], videoKbps: 5875 };
    return url.includes('measure') ? { video: vid, audio: [mp2, ac3] } : { audio: null };
  };
  try {
    // Multicast: /measure. Before the stream reports its tracks the chosen index (0) stands.
    const mc = { id: '233.50.230.40:5000', hls: null };
    video.audioTracks = [];
    player.play(mc);
    await settle();
    assert.deepEqual(await player.measure(), { video: vid, audio: mp2, videoKbps: 5875 });
    assert.equal(fetched[fetched.length - 1], 'http://127.0.0.1:8077/measure/233.50.230.40:5000');
    // Second track: entry 2 of the PMT-ordered answer.
    video.audioTracks = [{ language: 'deu' }, { language: 'eng' }];
    fire('playing');
    await settle();
    player.selectAudio(1);
    await settle();
    fire('playing');
    assert.deepEqual(await player.measure(), { video: vid, audio: ac3, videoKbps: 5875 });

    // HLS: /hlsmeasure for the playlist, never multicast.
    const hls = { id: '233.50.230.41:5000', hls: 'https://api.tv.init7.net/ch41/index.m3u8' };
    video.audioTracks = [{ language: 'deu' }, { language: 'eng' }];
    player.play(hls);
    fire('playing');
    await settle();
    assert.deepEqual(await player.measure(), { video: vid, audio: mp2, videoKbps: null }); // multicast only
    assert.equal(fetched[fetched.length - 1], 'http://127.0.0.1:8077/hlsmeasure?url=' + encodeURIComponent(hls.hls));

    // A delivery switch clears the track list; until the new stream reports it, the chosen track 2 is measured.
    player.selectAudio(1);
    await settle();
    fire('playing');
    player.setPreferMulticast(true);
    await settle();
    assert.deepEqual(await player.measure(), { video: vid, audio: ac3, videoKbps: 5875 });
    assert.equal(fetched[fetched.length - 1], 'http://127.0.0.1:8077/measure/233.50.230.41:5000');

    // No answer from the relay: rejected, so Stream info shows nothing measured.
    infoResponse = () => ({ audio: null, error: 'not playing' });
    await assert.rejects(player.measure(), /not playing/);
  } finally {
    player.setPreferMulticast(false);
  }
});
