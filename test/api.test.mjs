// The Init7 API client: pagination, retries with backoff, the request time limit and the FHD lists.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from '../src/app/js/api.js';

let handler = () => {
  throw new Error('no fetch handler');
};
const calls = [];
globalThis.fetch = (url, options = {}) => {
  calls.push({ url: String(url), options });
  return handler(String(url), options);
};
const ok = (body) => Promise.resolve({ ok: true, json: async () => body, text: async () => body });
const fail = (status = 500) => Promise.resolve({ ok: false, status });
// Lets pending promise callbacks run (setImmediate is not mocked).
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};
const reset = (fn) => {
  calls.length = 0;
  handler = fn;
};

test(
  'channels: the first page gives the count, the other pages are fetched in parallel and kept in order',
  { timeout: 5000 },
  async () => {
    const page = (offset, n) => Array.from({ length: n }, (_, i) => ({ pk: offset + i }));
    reset((url) => {
      const offset = Number(new URL(url).searchParams.get('offset'));
      // The last page answers first: the result must still follow the offsets.
      const delay = offset === 400 ? 0 : 5;
      return new Promise((r) => setTimeout(r, delay)).then(() =>
        ok({ count: 450, results: page(offset, offset === 400 ? 50 : 200) }),
      );
    });
    const list = await api.channels('de');
    assert.equal(list.length, 450);
    assert.deepEqual(
      list.map((c) => c.pk),
      Array.from({ length: 450 }, (_, i) => i),
    );
    const params = calls.map((c) => new URL(c.url).searchParams);
    assert.deepEqual(
      params.map((p) => p.get('offset')),
      ['0', '200', '400'],
    );
    assert.ok(params.every((p) => p.get('limit') === '200' && p.get('lang_order') === 'de'));
    assert.ok(calls.every((c) => c.url.startsWith('https://api.tv.init7.net/api/tvchannel/?')));
    assert.equal(calls[0].options.headers.Accept, 'application/json');
  },
);

test(
  'epg asks for programmes overlapping the window, 500 a page; one page means one request',
  { timeout: 5000 },
  async () => {
    reset(() => ok({ count: 2, results: [{ pk: 1 }, { pk: 2 }] }));
    const from = Date.UTC(2026, 11, 19, 12);
    const list = await api.epg(from, from + 6 * 3600000);
    assert.equal(list.length, 2);
    assert.equal(calls.length, 1);
    const p = new URL(calls[0].url).searchParams;
    assert.equal(p.get('stop__gte'), '2026-12-19T12:00:00.000Z');
    assert.equal(p.get('start__lte'), '2026-12-19T18:00:00.000Z');
    assert.equal(p.get('limit'), '500');

    // A count that fills the pages exactly asks for no empty page after them.
    reset(() => ok({ count: 1000, results: Array.from({ length: 500 }, (_, i) => ({ pk: i })) }));
    assert.equal((await api.epg(from, from + 3600000)).length, 1000);
    assert.equal(calls.length, 2);
  },
);

test('a failed request is retried after 1 s and 2 s, then the error is passed on', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answers = [fail(503), fail(503), ok({ allowed: true })];
  reset(() => answers.shift());
  const result = api.allowed();
  await settle();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(999);
  await settle();
  assert.equal(calls.length, 1, 'no retry before 1 s');
  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1999);
  await settle();
  assert.equal(calls.length, 2, 'no retry before 2 s');
  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls.length, 3);
  assert.deepEqual(await result, { allowed: true });

  answers = [fail(500), fail(500), fail(500), ok({ allowed: true })];
  reset(() => answers.shift());
  let outcome = null;
  api.allowed().then(
    () => (outcome = 'resolved'),
    (e) => (outcome = e.message),
  );
  await settle();
  t.mock.timers.tick(1000);
  await settle();
  t.mock.timers.tick(2000);
  await settle();
  t.mock.timers.tick(5000); // time for a retry that must not happen
  await settle();
  assert.equal(outcome, 'HTTP 500');
  assert.equal(calls.length, 3, 'two retries, no fourth request');
});

test('a request that never answers is aborted after 15 s and retried', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  reset((url, { signal }) =>
    calls.length === 1
      ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
      : ok({ allowed: true }),
  );
  const result = api.allowed();
  await settle();
  const first = calls[0].options.signal;
  t.mock.timers.tick(14999);
  await settle();
  assert.equal(first.aborted, false);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(first.aborted, true);
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(calls.length, 2);
  assert.deepEqual(await result, { allowed: true });
});

test('fhd keeps the list that loaded when the other fails', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'warn', () => {});
  reset((url) => (url.includes('fhd-mc') ? ok('#EXTM3U mc') : fail(404)));
  const result = api.fhd();
  await settle();
  t.mock.timers.tick(1000);
  await settle();
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual(await result, { mc: '#EXTM3U mc', hls: '' });
  assert.equal(calls.filter((c) => c.url.includes('fhd-hls')).length, 3);
  assert.equal(console.warn.mock.callCount(), 1);
});
