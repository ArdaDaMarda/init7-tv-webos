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
  // Default track on HLS channel -> direct HLS.
  const s1 = createSession(hlsCh);
  const p1 = selectStream(s1, { hasBridge: true, stream: hlsCh.id });
  assert.deepEqual(p1, { kind: 'hls', url: hlsCh.hls, track: 0, via: 'hls', filtered: false });
  assert.equal(buildStreamUrl(p1, fakeRelay), hlsCh.hls);

  // Non-default track on HLS channel -> /hls?track=n.
  s1.track = 2;
  const p2 = selectStream(s1, { hasBridge: true, stream: hlsCh.id });
  assert.deepEqual(p2, { kind: 'relay-hls', url: hlsCh.hls, track: 2, via: 'relay-hls', filtered: true });
  assert.equal(buildStreamUrl(p2, fakeRelay), fakeRelay.hlsUrl(hlsCh.hls, 2));

  // HLS fallback active -> /udp with optional ?track=n.
  const s2 = createSession(hlsCh, true);
  const p3 = selectStream(s2, { hasBridge: true, stream: hlsCh.id });
  assert.deepEqual(p3, { kind: 'relay-udp', stream: hlsCh.id, track: 0, via: 'relay-fallback', filtered: false });
  assert.equal(buildStreamUrl(p3, fakeRelay), 'http://127.0.0.1:8077/udp/233.50.230.1:5000');

  s2.track = 1;
  const p4 = selectStream(s2, { hasBridge: true, stream: hlsCh.id });
  assert.deepEqual(p4, { kind: 'relay-udp', stream: hlsCh.id, track: 1, via: 'relay-fallback', filtered: true });
  assert.equal(buildStreamUrl(p4, fakeRelay), 'http://127.0.0.1:8077/udp/233.50.230.1:5000?track=1');

  // Multicast-only channel with track 0 and track 1.
  const s3 = createSession(mcCh);
  const p5 = selectStream(s3, { hasBridge: true, stream: mcCh.id });
  assert.deepEqual(p5, { kind: 'relay-udp', stream: mcCh.id, track: 0, via: 'relay', filtered: false });
  assert.equal(buildStreamUrl(p5, fakeRelay), 'http://127.0.0.1:8077/udp/233.50.230.26:5000');

  s3.track = 1;
  const p6 = selectStream(s3, { hasBridge: true, stream: mcCh.id });
  assert.deepEqual(p6, { kind: 'relay-udp', stream: mcCh.id, track: 1, via: 'relay', filtered: true });
  assert.equal(buildStreamUrl(p6, fakeRelay), 'http://127.0.0.1:8077/udp/233.50.230.26:5000?track=1');

  // Desktop (no PalmServiceBridge) falls back to direct HLS even if track > 0.
  const s4 = createSession(hlsCh);
  s4.track = 1;
  const p7 = selectStream(s4, { hasBridge: false, stream: hlsCh.id });
  assert.equal(p7.kind, 'hls');
  assert.equal(p7.filtered, false);
});

test('nextAfterFailure escalates: filtered track -> default, HLS -> multicast, else backoff retry', () => {
  const caps = { hasBridge: true, canMulticast: true };
  const notStarted = createAttempt();

  // 1. Filtered stream that never started: 1st fail retries, 2nd fail drops to track 0 with toast.
  const s = createSession(mcCh);
  s.track = 1;
  s.filtered = true;
  s.via = 'relay';
  const r1 = nextAfterFailure(s, notStarted, 'error', caps);
  assert.deepEqual(r1, { action: 'retry', delay: 1000, patch: { failures: 1, filterFails: 1 } });

  Object.assign(s, r1.patch);
  assert.equal(FILTER_ATTEMPTS, 2);
  const r2 = nextAfterFailure(s, notStarted, 'error', caps);
  assert.equal(r2.action, 'retry');
  assert.equal(r2.delay, 2000);
  assert.ok(r2.toast);
  assert.deepEqual(r2.patch, { failures: 2, filterFails: 0, filterGaveUp: true, track: 0 });

  // 2. HLS error: 1st retries HLS, 2nd switches to multicast fallback.
  const h = createSession(hlsCh);
  h.via = 'hls';
  const h1 = nextAfterFailure(h, notStarted, 'error', caps);
  assert.deepEqual(h1, { action: 'retry', delay: 1000, patch: { failures: 1 } });

  Object.assign(h, h1.patch);
  const h2 = nextAfterFailure(h, notStarted, 'error', caps);
  assert.deepEqual(h2, { action: 'fallback', delay: 1000, patch: { fallback: 'trying', failures: 0 } });

  // 3. HLS stall triggers multicast fallback immediately on the first stall.
  const hs = createSession(hlsCh);
  hs.via = 'hls';
  const hs1 = nextAfterFailure(hs, notStarted, 'stalled', caps);
  assert.equal(hs1.action, 'fallback');
  assert.deepEqual(hs1.patch, { fallback: 'trying', failures: 0 });

  // 4. Tentative multicast fallback that fails before moving reverts to HLS and sets fallback='failed'.
  Object.assign(hs, hs1.patch);
  hs.via = 'relay-fallback';
  const hs2 = nextAfterFailure(hs, notStarted, 'error', caps);
  assert.deepEqual(hs2, {
    action: 'retry',
    delay: 1000,
    patch: { fallback: 'failed', failures: 1 },
    evictFallback: true,
  });

  // Subsequent HLS stalls stay on HLS (no bounce back to broken multicast).
  Object.assign(hs, hs2.patch);
  hs.via = 'hls';
  const hs3 = nextAfterFailure(hs, notStarted, 'stalled', caps);
  assert.deepEqual(hs3, { action: 'retry', delay: 2000, patch: { failures: 2 } });

  // 5. Committed HLS fallback that later fails twice evicts the 30-min fallback entry.
  const committed = createSession(hlsCh, true);
  committed.via = 'relay-fallback';
  const c1 = nextAfterFailure(committed, notStarted, 'error', caps);
  assert.equal(c1.evictFallback, undefined);
  Object.assign(committed, c1.patch);
  const c2 = nextAfterFailure(committed, notStarted, 'error', caps);
  assert.equal(c2.evictFallback, true);
  assert.equal(c2.patch.fallback, 'none');

  // 6. Backoff caps at 15 s.
  const mc = createSession(mcCh);
  mc.via = 'relay';
  mc.failures = 5;
  assert.equal(nextAfterFailure(mc, notStarted, 'error', caps).delay, 15000);
});

test('a failing chosen track reverts a tentative fallback to HLS, but drops to track 0 on a committed one', () => {
  const caps = { hasBridge: true, canMulticast: true };
  const notStarted = createAttempt();
  assert.deepEqual(notStarted, { lastTime: -1, stuckTicks: 0, audioApplied: false, runBase: 0 });

  // Tentative fallback (e.g. a NAR channel skipping to track 1 before the clock moved): back to HLS at
  // once, keeping the chosen track (served by /hls?track=n), without counting a filter failure.
  const trying = createSession(hlsCh);
  Object.assign(trying, { fallback: 'trying', via: 'relay-fallback', track: 1, filtered: true });
  const t1 = nextAfterFailure(trying, notStarted, 'error', caps);
  assert.deepEqual(t1, {
    action: 'retry',
    delay: 1000,
    patch: { fallback: 'failed', failures: 1 },
    evictFallback: true,
  });
  Object.assign(trying, t1.patch);
  assert.equal(trying.track, 1);
  assert.equal(selectStream(trying, { hasBridge: true, stream: hlsCh.id }).kind, 'relay-hls');

  // Committed fallback: the chosen track fails twice on multicast, then multicast plays track 0.
  const active = createSession(hlsCh, true);
  Object.assign(active, { via: 'relay-fallback', track: 1, filtered: true });
  const a1 = nextAfterFailure(active, notStarted, 'error', caps);
  assert.deepEqual(a1, { action: 'retry', delay: 1000, patch: { failures: 1, filterFails: 1 } });
  Object.assign(active, a1.patch);
  const a2 = nextAfterFailure(active, notStarted, 'error', caps);
  assert.deepEqual(a2.patch, { failures: 2, filterFails: 0, filterGaveUp: true, track: 0 });
  assert.ok(a2.toast);
  Object.assign(active, a2.patch);
  assert.equal(selectStream(active, { hasBridge: true, stream: hlsCh.id }).via, 'relay-fallback');

  // A filtered stream that did start (audio applied) and fails later is just retried.
  const started = Object.assign(createAttempt(), { audioApplied: true });
  const mcs = createSession(mcCh);
  Object.assign(mcs, { via: 'relay', track: 1, filtered: true });
  assert.deepEqual(nextAfterFailure(mcs, started, 'stalled', caps).patch, { failures: 1 });
});

test('isMulticast validates IPv4 multicast addresses', () => {
  assert.equal(isMulticast('233.50.230.26:5000'), true);
  assert.equal(isMulticast('224.0.0.1:1234'), true);
  assert.equal(isMulticast('192.168.1.1:5000'), false);
  assert.equal(isMulticast(''), false);
});
