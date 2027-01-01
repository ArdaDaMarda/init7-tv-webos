import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEpgStore } from '../src/app/js/epg.js';

const H = 3600000;
const T0 = Date.UTC(2026, 9, 19, 0, 0); // block-aligned (6 h blocks)
const CH = { src: 'udp://@233.50.230.80:5000' };
const ID = '233.50.230.80:5000';

const prog = (pk, startH, stopH, title = pk) => ({
  pk,
  channel: CH,
  timeslot: { lower: new Date(T0 + startH * H).toISOString(), upper: new Date(T0 + stopH * H).toISOString() },
  title,
  sub_title: '',
  desc: '',
  categories: [],
});

function storeWith(programmes) {
  const calls = [];
  const store = createEpgStore(async (from, to) => {
    calls.push([from, to]);
    return programmes.filter((p) => Date.parse(p.timeslot.upper) >= from && Date.parse(p.timeslot.lower) <= to);
  });
  return { store, calls };
}

test('loads 6 h blocks once and dedupes programmes spanning block borders', async () => {
  const { store, calls } = storeWith([prog('a', 1, 2), prog('b', 5, 7), prog('c', 7, 8)]);
  await store.ensure(T0, T0 + 12 * H);
  await store.ensure(T0 + H, T0 + 2 * H); // already loaded
  assert.equal(calls.length, 2);
  assert.deepEqual(
    store.range(ID, T0, T0 + 12 * H).map((p) => p.id),
    ['a', 'b', 'c'],
  );
});

test('at / nowNext / range', async () => {
  const { store } = storeWith([prog('a', 1, 2), prog('b', 2, 3), prog('c', 4, 5)]);
  await store.ensure(T0, T0 + 6 * H);
  assert.equal(store.at(ID, T0 + 1.5 * H).id, 'a');
  assert.equal(store.at(ID, T0 + 3.5 * H), null);
  const nn = store.nowNext(ID, T0 + 1.5 * H);
  assert.deepEqual([nn.now.id, nn.next.id], ['a', 'b']);
  const gap = store.nowNext(ID, T0 + 3.5 * H);
  assert.deepEqual([gap.now, gap.next.id], [null, 'c']);
  assert.deepEqual(store.nowNext('unknown'), {});
  assert.deepEqual(
    store.range(ID, T0 + 1.5 * H, T0 + 4.5 * H).map((p) => p.id),
    ['a', 'b', 'c'],
  );
});

test('nowNext without a time uses the injected clock', async () => {
  const store = createEpgStore(
    async () => [prog('a', 1, 2), prog('b', 2, 3)],
    () => T0 + 1.5 * H,
  );
  await store.ensure(T0, T0 + 6 * H);
  assert.deepEqual([store.nowNext(ID).now.id, store.nowNext(ID).next.id], ['a', 'b']);
});

test('a failed block waits 5 s, then the next ensure() loads it again', async () => {
  let now = T0;
  let fail = true;
  let calls = 0;
  const store = createEpgStore(
    async () => {
      calls++;
      if (fail) throw new Error('offline');
      return [prog('a', 1, 2)];
    },
    () => now,
  );
  await store.ensure(T0, T0 + H);
  assert.equal(store.at(ID, T0 + 1.5 * H), null);
  fail = false;
  now += 4000;
  await store.ensure(T0, T0 + H);
  assert.equal(calls, 1, 'too early');
  now += 1000;
  await store.ensure(T0, T0 + H);
  assert.equal(calls, 2);
  assert.equal(store.at(ID, T0 + 1.5 * H).id, 'a');
});

test('a listener that asks for the same hours again, as the open guide does, does not loop while loading fails', async () => {
  let calls = 0;
  const store = createEpgStore(
    async () => {
      calls++;
      throw new Error('offline');
    },
    () => T0,
  );
  const redraws = [];
  store.onChange(() => {
    if (calls < 10) redraws.push(store.ensure(T0, T0 + H)); // the limit only keeps a broken store from hanging the test
  });
  await store.ensure(T0, T0 + H);
  for (const redraw of redraws) await redraw; // also those added meanwhile
  assert.equal(redraws.length, 1);
  assert.equal(calls, 1);
});

test('prune keeps the 6 days the guide shows (and half a day more) and notifies listeners on load', async () => {
  const { store } = storeWith([prog('old', 0, 1), prog('new', 20, 21)]);
  let changes = 0;
  store.onChange(() => changes++);
  await store.ensure(T0, T0 + 24 * H);
  assert.ok(changes > 0);
  store.prune(T0 + (6 * 24 + 1) * H);
  assert.equal(store.range(ID, T0, T0 + 24 * H).length, 2);
  store.prune(T0 + (6.5 * 24 + 2) * H);
  assert.deepEqual(
    store.range(ID, T0, T0 + 24 * H).map((p) => p.id),
    ['new'],
  );
});

test('a stale block is reloaded and picks up changed, added and cancelled programmes', async () => {
  let now = T0 + H;
  let data = [prog('a', 1, 2, 'Old title'), prog('b', 2, 3), prog('gone', 3, 4)];
  let calls = 0;
  const store = createEpgStore(
    async () => {
      calls++;
      return data;
    },
    () => now,
  );
  await store.ensure(T0, T0 + 6 * H);
  await store.ensure(T0, T0 + 6 * H); // fresh: no second request
  assert.equal(calls, 1);

  data = [prog('a', 1, 2, 'New title'), prog('b', 2, 3), prog('c', 3, 5)];
  now += 2 * H;
  await store.ensure(T0, T0 + 6 * H); // 2 h old: still fresh
  assert.equal(calls, 1);
  now += 1.5 * H;
  await store.ensure(T0, T0 + 6 * H); // 3.5 h old: reloaded
  assert.equal(calls, 2);
  assert.deepEqual(
    store.range(ID, T0, T0 + 6 * H).map((p) => p.id + ':' + p.title),
    ['a:New title', 'b:b', 'c:c'],
  );
});

test('a past block is reloaded only until it was loaded after its end', async () => {
  let now = T0 + H;
  let calls = 0;
  const store = createEpgStore(
    async () => {
      calls++;
      return [prog('a', 1, 2)];
    },
    () => now,
  );
  await store.ensure(T0, T0 + 6 * H);
  now = T0 + 10 * H; // loaded before its end: the schedule may have changed since
  await store.ensure(T0, T0 + 6 * H);
  assert.equal(calls, 2);
  now = T0 + 100 * H;
  await store.ensure(T0, T0 + 6 * H);
  assert.equal(calls, 2);
});

test('a failed refresh keeps the old data and waits before retrying', async () => {
  let now = T0 + H;
  let fail = false;
  let calls = 0;
  const store = createEpgStore(
    async () => {
      calls++;
      if (fail) throw new Error('offline');
      return [prog('a', 1, 2)];
    },
    () => now,
  );
  await store.ensure(T0, T0 + 6 * H);
  fail = true;
  now += 3.5 * H;
  await store.ensure(T0, T0 + 6 * H);
  assert.equal(calls, 2);
  assert.equal(store.at(ID, T0 + 1.5 * H).id, 'a');
  now += 60000;
  await store.ensure(T0, T0 + 6 * H); // 1 min later: no retry yet
  assert.equal(calls, 2);
  now += 5 * 60000;
  await store.ensure(T0, T0 + 6 * H);
  assert.equal(calls, 3);
});

test('loading() is true only during an initial block fetch and notifies on failure', async () => {
  let now = T0 + H;
  let release;
  let shouldFail = false;
  let notices = 0;
  const store = createEpgStore(
    () =>
      new Promise((res, rej) => {
        release = () => (shouldFail ? rej(new Error('offline')) : res([prog('a', 1, 2)]));
      }),
    () => now,
  );
  store.onChange(() => notices++);

  assert.equal(store.loading(T0 + H), false);
  const first = store.ensure(T0, T0 + 6 * H);
  assert.equal(store.loading(T0 + H), true);
  shouldFail = true;
  release();
  await first;
  assert.equal(store.loading(T0 + H), false);
  assert.equal(notices, 1, 'failure on initial load notifies listeners');

  shouldFail = false;
  now += 5000; // a failed block waits this long
  const second = store.ensure(T0, T0 + 6 * H);
  assert.equal(store.loading(T0 + H), true);
  release();
  await second;
  assert.equal(store.loading(T0 + H), false);

  // Stale background refresh keeps loading() false because data is already present.
  now += 3.5 * H;
  const refresh = store.ensure(T0, T0 + 6 * H);
  assert.equal(store.loading(T0 + H), false);
  release();
  await refresh;
});
