// Status line texts: the likely cause of a failure, with a pointer to Prefer multicast where it helps.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retryText } from '../src/app/js/status-text.js';

test('retryText stays quiet on the 1st retry and then says what keeps failing', () => {
  const hlsTv = { transport: 'hls', otherTransport: true, reason: 'error' };
  assert.equal(retryText({ ...hlsTv, retries: 1 }), null);
  assert.equal(
    retryText({ ...hlsTv, retries: 2 }),
    'HLS stream keeps failing (attempt 2) — try Prefer multicast (▶ menu)',
  );
  // Desktop (no toggle) and multicast-only channels: no pointer to a setting that can't help.
  assert.equal(retryText({ ...hlsTv, otherTransport: false, retries: 3 }), 'Reconnecting… (attempt 3)');
  assert.equal(retryText({ transport: 'multicast', otherTransport: false, retries: 2 }), 'Reconnecting… (attempt 2)');
  // Multicast on an HLS channel (Prefer multicast on) that keeps failing for another reason.
  assert.equal(retryText({ transport: 'multicast', otherTransport: true, retries: 2 }), 'Reconnecting… (attempt 2)');
});

test('retryText says when a channel sends no picture or sound, from the first check and without a count', () => {
  const noAv = 'Channel not sending picture or sound — trying again';
  assert.equal(retryText({ noAv: true, transport: 'multicast', otherTransport: false, retries: 0 }), noAv);
  assert.equal(retryText({ noAv: true, transport: 'multicast', otherTransport: true, retries: 5 }), noAv);
  assert.equal(
    retryText({ noAv: true, reason: 'relay unavailable', retries: 2, transport: 'multicast' }),
    'TV relay service not running — restart the app',
  );
});

test('retryText names missing multicast and a missing relay at once', () => {
  const igmp = 'No multicast stream received — check router IGMP settings';
  assert.equal(retryText({ noMulticast: true, transport: 'multicast', otherTransport: false, retries: 0 }), igmp);
  assert.equal(
    retryText({ noMulticast: true, transport: 'multicast', otherTransport: true, retries: 0 }),
    igmp + ', or turn off Prefer multicast (▶ menu)',
  );
  assert.equal(
    retryText({ reason: 'relay unavailable', retries: 1, transport: 'multicast' }),
    'TV relay service not running — restart the app',
  );
});
