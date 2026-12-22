// The IGMP hint in a fresh app, where multicast hasn't played yet (its own file: the player remembers that it has).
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
  load() {},
  play: () => Promise.resolve(),
};
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};
globalThis.window = globalThis;
globalThis.document = { hidden: false, getElementById: () => video, createElement: () => ({}) };
globalThis.PalmServiceBridge = class {
  call() {
    this.onservicecallback(JSON.stringify({ returnValue: true, port: 8077 }));
  }
};
const silent = (id) => ({ feeds: [{ channel: id, packets: 0 }], lastError: null });
let answer = {};
globalThis.fetch = async () => ({ json: async () => answer });

test('the IGMP hint comes after 6 s until multicast has played, then after 11 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { player } = await import('../src/app/js/player.js');
  let states = [];
  player.onState = (s, detail) => states.push({ s, detail });
  const hint = () => states.some((x) => x.s === 'no-multicast');
  const a = { id: '233.50.230.1:5000', hls: null };
  const b = { id: '233.50.230.2:5000', hls: null };

  answer = silent(a.id);
  player.play(a);
  await settle();
  t.mock.timers.tick(6000);
  await settle();
  assert.equal(hint(), true);
  listeners.playing(); // the packets did arrive in the end
  await settle();

  states = [];
  answer = silent(b.id);
  player.play(b);
  await settle();
  t.mock.timers.tick(6000);
  await settle();
  assert.equal(hint(), false);

  // A chosen track fails after 6 s without a PMT: the check of the second try shows the hint.
  listeners.error();
  t.mock.timers.tick(1000);
  await settle();
  t.mock.timers.tick(5999);
  await settle();
  assert.equal(hint(), false);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(hint(), true);

  // A group that can't be joined at all is reported at once, however well multicast worked before.
  states = [];
  answer = { feeds: [], lastError: 'addMembership: Error: ENODEV' };
  player.play(a);
  await settle();
  t.mock.timers.tick(6000);
  await settle();
  assert.equal(hint(), true);
});
