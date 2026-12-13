// Pure unit tests for playback URL selection and failure escalation (no fake <video> or DOM).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildStreamUrl,
  createAttempt,
  createSession,
  FILTER_ATTEMPTS,
  isMulticast,
  nextAfterFailure,
  selectStream,
} from '../src/app/js/player-state.js';

const fakeRelay = {
  url: (group, track) => `http://127.0.0.1:8077/udp/${group}${track > 0 ? `?track=${track}` : ''}`,
  hlsUrl: (playlist, track) => `http://127.0.0.1:8077/hls?track=${track}&url=${encodeURIComponent(playlist)}`,
};

const hlsCh = { id: '233.50.230.1:5000', hls: 'https://api.tv.init7.net/ch/index.m3u8' };
const mcCh = { id: '233.50.230.26:5000', hls: null };

test('selectStream picks direct HLS, /hls?track=n, or /udp?track=n according to session state', () => {
  const tv = { hasBridge: true, stream: hlsCh.id, preferMulticast: false };
  // Default track on HLS channel -> direct HLS.
  const s1 = createSession(hlsCh);
  const p1 = selectStream(s1, tv);
  assert.deepEqual(p1, { kind: 'hls', url: hlsCh.hls, track: 0, via: 'hls', filtered: false });
  assert.equal(buildStreamUrl(p1, fakeRelay), hlsCh.hls);

  // Non-default track on HLS channel -> /hls?track=n.
  s1.track = 2;
  const p2 = selectStream(s1, tv);
  assert.deepEqual(p2, { kind: 'relay-hls', url: hlsCh.hls, track: 2, via: 'relay-hls', filtered: true });
  assert.equal(buildStreamUrl(p2, fakeRelay), fakeRelay.hlsUrl(hlsCh.hls, 2));

  // Multicast-only channel with track 0 and track 1.
  const mcTv = { hasBridge: true, stream: mcCh.id, preferMulticast: false };
  const s3 = createSession(mcCh);
  const p5 = selectStream(s3, mcTv);
  assert.deepEqual(p5, { kind: 'relay-udp', stream: mcCh.id, track: 0, via: 'relay', filtered: false });
  assert.equal(buildStreamUrl(p5, fakeRelay), 'http://127.0.0.1:8077/udp/233.50.230.26:5000');

  s3.track = 1;
  const p6 = selectStream(s3, mcTv);
  assert.deepEqual(p6, { kind: 'relay-udp', stream: mcCh.id, track: 1, via: 'relay', filtered: true });
  assert.equal(buildStreamUrl(p6, fakeRelay), 'http://127.0.0.1:8077/udp/233.50.230.26:5000?track=1');

  // Desktop (no PalmServiceBridge) plays direct HLS even if track > 0.
  const s4 = createSession(hlsCh);
  s4.track = 1;
  const p7 = selectStream(s4, { hasBridge: false, stream: hlsCh.id, preferMulticast: false });
  assert.equal(p7.kind, 'hls');
  assert.equal(p7.filtered, false);
});

test('selectStream with preferMulticast plays every channel over multicast, on the TV only', () => {
  const mcPref = { hasBridge: true, stream: hlsCh.id, preferMulticast: true };
  const s = createSession(hlsCh);
  const p1 = selectStream(s, mcPref);
  assert.deepEqual(p1, { kind: 'relay-udp', stream: hlsCh.id, track: 0, via: 'relay', filtered: false });
  assert.equal(buildStreamUrl(p1, fakeRelay), 'http://127.0.0.1:8077/udp/233.50.230.1:5000');

  s.track = 1;
  const p2 = selectStream(s, mcPref);
  assert.deepEqual(p2, { kind: 'relay-udp', stream: hlsCh.id, track: 1, via: 'relay', filtered: true });
  assert.equal(buildStreamUrl(p2, fakeRelay), 'http://127.0.0.1:8077/udp/233.50.230.1:5000?track=1');

  // The FHD stream address is used, not the channel id.
  const fhd = { id: hlsCh.id, stream: '233.50.230.201:5000', hls: hlsCh.hls };
  assert.equal(selectStream(createSession(fhd), { ...mcPref, stream: fhd.stream }).stream, fhd.stream);

  // Multicast-only channels are the same either way.
  const mc = createSession(mcCh);
  assert.deepEqual(
    selectStream(mc, { hasBridge: true, stream: mcCh.id, preferMulticast: true }),
    selectStream(mc, { hasBridge: true, stream: mcCh.id, preferMulticast: false }),
  );

  // Desktop has no relay: the preference is ignored.
  assert.equal(selectStream(createSession(hlsCh), { ...mcPref, hasBridge: false }).kind, 'hls');
});

test('nextAfterFailure retries on the same transport; a filtered track drops to the default', () => {
  const notStarted = createAttempt();
  assert.deepEqual(notStarted, {
    lastTime: -1,
    stuckTicks: 0,
    audioApplied: false,
    runBase: 0,
    playBase: null,
    stable: false,
  });

  // 1. Filtered stream that never started: 1st fail retries, 2nd fail drops to track 0 with toast.
  const s = createSession(mcCh);
  s.track = 1;
  s.filtered = true;
  s.via = 'relay';
  const r1 = nextAfterFailure(s, notStarted);
  assert.deepEqual(r1, { delay: 1000, patch: { failures: 1, filterFails: 1 } });

  Object.assign(s, r1.patch);
  assert.equal(FILTER_ATTEMPTS, 2);
  const r2 = nextAfterFailure(s, notStarted);
  assert.equal(r2.delay, 2000);
  assert.equal(r2.gaveUpTrack, 1);
  assert.deepEqual(r2.patch, { failures: 2, filterFails: 0, filterGaveUp: true, track: 0 });

  // A relay service that isn't available never costs the chosen track, however often it fails.
  const down = createSession(mcCh);
  Object.assign(down, { track: 1, filtered: true });
  for (const delay of [1000, 2000, 4000]) {
    const step = nextAfterFailure(down, notStarted, 'relay unavailable');
    assert.deepEqual(step, { delay, patch: { failures: down.failures + 1 } });
    Object.assign(down, step.patch);
  }
  assert.equal(down.track, 1);

  // The same rule on HLS: the default track stays on HLS.
  const hf = createSession(hlsCh);
  Object.assign(hf, { via: 'relay-hls', track: 1, filtered: true, filterFails: 1 });
  const hf1 = nextAfterFailure(hf, notStarted);
  Object.assign(hf, hf1.patch);
  assert.equal(hf.track, 0);
  assert.equal(selectStream(hf, { hasBridge: true, stream: hlsCh.id, preferMulticast: false }).kind, 'hls');

  // 2. HLS errors and stalls only ever retry, with backoff (no switch to multicast).
  const h = createSession(hlsCh);
  h.via = 'hls';
  for (const delay of [1000, 2000, 4000]) {
    const step = nextAfterFailure(h, notStarted);
    assert.deepEqual(step, { delay, patch: { failures: h.failures + 1 } });
    Object.assign(h, step.patch);
  }
  assert.equal(selectStream(h, { hasBridge: true, stream: hlsCh.id, preferMulticast: false }).kind, 'hls');

  // 3. A filtered stream that did start (audio applied) and fails later is just retried.
  const started = Object.assign(createAttempt(), { audioApplied: true });
  const mcs = createSession(mcCh);
  Object.assign(mcs, { via: 'relay', track: 1, filtered: true });
  assert.deepEqual(nextAfterFailure(mcs, started).patch, { failures: 1 });

  // 4. Backoff caps at 15 s.
  const mc = createSession(mcCh);
  mc.via = 'relay';
  mc.failures = 5;
  assert.equal(nextAfterFailure(mc, notStarted).delay, 15000);
});

test('isMulticast validates IPv4 multicast addresses', () => {
  assert.equal(isMulticast('233.50.230.26:5000'), true);
  assert.equal(isMulticast('224.0.0.1:1234'), true);
  assert.equal(isMulticast('192.168.1.1:5000'), false);
  assert.equal(isMulticast(''), false);
});
