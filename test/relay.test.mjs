// Relay client reconnect behavior when the Luna subscription drops.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const bridges = [];
globalThis.window = globalThis;
globalThis.PalmServiceBridge = class {
  constructor() {
    bridges.push(this);
  }
  call(uri, params) {
    this.uri = uri;
    this.params = params;
  }
};

test('relay.ready waits for a restarted service after a failed callback instead of using a stale port', async () => {
  const { relay } = await import('../src/app/js/relay.js');

  const first = relay.ready();
  assert.equal(bridges.length, 1);
  assert.equal(relay.isReady(), false);

  bridges[0].onservicecallback(JSON.stringify({ returnValue: true, port: 8077 }));
  await first;
  assert.equal(relay.isReady(), true);

  // Service crashes or drops subscription: port must be cleared.
  bridges[0].onservicecallback(JSON.stringify({ returnValue: false, errorText: 'service exited' }));
  assert.equal(relay.isReady(), false);

  // Next ready() starts a new bridge and does not resolve until it reports a port again.
  let settled = false;
  const second = relay.ready().then(() => {
    settled = true;
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(bridges.length, 2);
  assert.equal(settled, false);

  bridges[1].onservicecallback(JSON.stringify({ returnValue: true, port: 8078 }));
  await second;
  assert.equal(settled, true);
  assert.equal(relay.isReady(), true);
  assert.equal(relay.url('233.50.230.1:5000'), 'http://127.0.0.1:8078/udp/233.50.230.1:5000');
});
