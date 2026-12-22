// The audio track chosen per channel, stored with the other settings.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, v) },
});

test('a chosen track is stored per channel, survives a restart, and the default removes it', async () => {
  const { recallTrack, rememberTrack } = await import('../src/app/js/audio-memory.js');
  assert.equal(recallTrack('a'), null);
  rememberTrack('a', 1, 'fra');
  rememberTrack('b', 2, undefined);
  assert.deepEqual(recallTrack('a'), { track: 1, lang: 'fra' });
  assert.deepEqual(recallTrack('b'), { track: 2, lang: '' });

  // A fresh copy of the settings module reads what was stored, like the app after a restart.
  const { settings } = await import('../src/app/js/settings.js?restart');
  assert.deepEqual(settings.get('audioTracks'), { a: { track: 1, lang: 'fra' }, b: { track: 2, lang: '' } });

  rememberTrack('a', 0, 'deu');
  assert.equal(recallTrack('a'), null);
  assert.equal(recallTrack('b').track, 2);
});
