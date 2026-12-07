// Relay service hardening: port fallback + concurrent start, /info abort & incremental PMT scan,
// and batched multicast burst delivery.
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';

const require = createRequire(import.meta.url);
const Module = require('module');
const https = require('https');
const { crc32 } = require('../src/service/relay-core.js');

const handlers = {};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request !== 'webos-service') return realLoad.call(this, request, ...rest);
  return class {
    constructor() {
      this.activityManager = { create: (name, cb) => cb({}), complete() {} };
    }
    register(name, start, cancel) {
      handlers[name] = { start, cancel };
    }
  };
};

// Fake UDP sockets so multicast endpoints can be tested without network traffic.
const sockets = [];
dgram.createSocket = () => {
  const sock = new EventEmitter();
  sock.joined = [];
  sock.closed = false;
  sock.bind = (opts, cb) => {
    sock.bound = opts;
    if (cb) setImmediate(cb);
  };
  sock.addMembership = (group) => sock.joined.push(group);
  sock.dropMembership = (group) => {
    sock.dropped = group;
  };
  sock.close = () => {
    sock.closed = true;
  };
  sockets.push(sock);
  return sock;
};

// Tiny MPEG-TS packet helpers.
const PMT_PID = 0x100;
function psi(pid, tableId, body) {
  const len = body.length + 4;
  const sec = Buffer.concat([Buffer.from([tableId, 0xb0 | (len >> 8), len & 0xff]), body]);
  const c = crc32(sec);
  const p = Buffer.alloc(188, 0xff);
  Buffer.from([0x47, 0x40 | (pid >> 8), pid & 0xff, 0x10, 0]).copy(p);
  sec.copy(p, 5);
  Buffer.from([c >>> 24, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff]).copy(p, 5 + sec.length);
  return p;
}
const es = (type, pid, lang) =>
  Buffer.concat([
    Buffer.from([type, 0xe0 | (pid >> 8), pid & 0xff, 0xf0, lang ? 6 : 0]),
    lang ? Buffer.concat([Buffer.from([0x0a, 4]), Buffer.from(lang, 'latin1'), Buffer.from([0])]) : Buffer.alloc(0),
  ]);
const pat = psi(0, 0x00, Buffer.from([0, 1, 0xc1, 0, 0, 0, 1, 0xe0 | (PMT_PID >> 8), PMT_PID & 0xff]));
const pmt = psi(
  PMT_PID,
  0x02,
  Buffer.concat([
    Buffer.from([0, 1, 0xc1, 0, 0, 0xe1, 0x10, 0xf0, 0]),
    es(0x1b, 272),
    es(0x03, 273, 'deu'),
    es(0x03, 274, 'eng'),
  ]),
);
function dataPacket(pid, fill) {
  const p = Buffer.alloc(188, fill);
  Buffer.from([0x47, pid >> 8, pid & 0xff, 0x10]).copy(p);
  return p;
}

async function until(cond, what) {
  for (let i = 0; i < 200; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail('timed out waiting for ' + what);
}

let blocker;
let port = 0;

before(async () => {
  // Ensure default port 8077 is busy so service.js exercises EADDRINUSE fallback to an ephemeral port.
  // If another parallel test file already holds 8077, that satisfies the precondition too.
  blocker = net.createServer();
  await new Promise((resolve) => {
    blocker.once('error', () => resolve());
    blocker.listen(8077, '127.0.0.1', resolve);
  });
  require('../src/service/service.js');
});

after(() => {
  if (handlers.start) {
    handlers.start.cancel();
    handlers.start.cancel();
  }
  if (blocker.listening) blocker.close();
});

test('concurrent start calls wait for bind and fall back when port 8077 is busy', async () => {
  const p1 = new Promise((respond) => handlers.start.start({ isSubscription: true, respond }));
  const p2 = new Promise((respond) => handlers.start.start({ isSubscription: true, respond }));
  const [a1, a2] = await Promise.all([p1, p2]);
  assert.equal(a1.returnValue, true);
  assert.equal(a2.returnValue, true);
  assert.equal(a1.port, a2.port);
  assert.ok(a1.port > 0 && a1.port !== 8077, 'fell back from busy port 8077');
  port = a1.port;

  const st = await new Promise((respond) => handlers.stats.start({ respond }));
  assert.equal(st.listening, true);
  assert.equal(st.port, port);
});

test('/info scans incrementally and answers on the datagram where the PMT arrives', async () => {
  const beforeCount = sockets.length;
  const resPromise = new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/info/233.50.230.50:5000', agent: false }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve(JSON.parse(body)));
      })
      .on('error', reject);
  });
  await until(() => sockets.length > beforeCount, 'info UDP socket');
  const sock = sockets[sockets.length - 1];
  // Only 2 datagrams (not 20): PAT then PMT -> immediate JSON reply and socket close.
  sock.emit('message', pat);
  sock.emit('message', pmt);
  const json = await resPromise;
  assert.deepEqual(json.video, { pid: 272, codec: 'H.264' });
  assert.deepEqual(
    json.audio.map((a) => [a.pid, a.lang]),
    [
      [273, 'deu'],
      [274, 'eng'],
    ],
  );
  assert.equal(sock.closed, true);
});

test('/info closes its UDP socket right away when the client disconnects early', async () => {
  const beforeCount = sockets.length;
  const req = http.get({ host: '127.0.0.1', port, path: '/info/233.50.230.51:5000', agent: false }, () => {});
  req.on('error', () => {});
  await until(() => sockets.length > beforeCount, 'info UDP socket');
  const sock = sockets[sockets.length - 1];
  assert.equal(sock.closed, false);
  req.destroy();
  await until(() => sock.closed, 'socket closed on client abort');
  assert.equal(sock.closed, true);
});

test('/udp flushes a >256 KB buffered burst in batches intact and cleans up on client close', async () => {
  const beforeCount = sockets.length;
  const first = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.60:5000' }, (res) => {
    res.resume();
  });
  first.on('error', () => {});
  await until(() => sockets.length > beforeCount, 'feed UDP socket');
  const sock = sockets[sockets.length - 1];

  // Push >300 KB into the channel's stream buffer (exceeds 256 KB BURST_BATCH).
  const frame = Buffer.concat([pat, pmt, dataPacket(272, 1), dataPacket(273, 2), dataPacket(274, 3)]);
  const repeats = 350; // 350 * 940 B = ~329 KB
  for (let i = 0; i < repeats; i++) sock.emit('message', frame);

  // Second client connects with ?audio=274 and must receive the whole filtered burst across batches.
  // Kept packets per frame: PAT + PMT + 272 + 274 = 4 * 188 = 752 B -> 350 * 752 = 263,200 B.
  const expected = repeats * 4 * 188;
  let received = Buffer.alloc(0);
  const second = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.60:5000?audio=274' }, (res) => {
    res.on('data', (d) => (received = Buffer.concat([received, d])));
  });
  second.on('error', () => {});
  await until(() => received.length >= expected, 'full batched filtered burst');
  assert.equal(received.length, expected);

  // /info for this active feed reads from its buffer without creating a new UDP socket.
  const sockCountBeforeInfo = sockets.length;
  const info = await new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/info/233.50.230.60:5000', agent: false }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve(JSON.parse(body)));
      })
      .on('error', reject);
  });
  assert.equal(sockets.length, sockCountBeforeInfo);
  assert.equal(info.audio.length, 2);

  // /stats includes per-feed UDP packet count.
  const statsJson = await new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/stats', agent: false }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve(JSON.parse(body)));
      })
      .on('error', reject);
  });
  const feedStat = statsJson.feeds.find((f) => f.channel === '233.50.230.60:5000');
  assert.equal(feedStat.packets, repeats);

  first.destroy();
  second.destroy();
  await until(async () => {
    const st = await new Promise((respond) => handlers.stats.start({ respond }));
    return st.clients === 0;
  }, 'clients count returns to 0');
});

test('/info falls back to an HLS Range probe when multicast fails and strips remuxed PIDs', async () => {
  const hevcPmt = psi(
    PMT_PID,
    0x02,
    Buffer.concat([
      Buffer.from([0, 1, 0xc1, 0, 0, 0xe1, 0x10, 0xf0, 0]),
      es(0x24, 256),
      es(0x81, 257, 'deu'),
      es(0x81, 258, 'eng'),
    ]),
  );
  const segBuf = Buffer.concat([pat, hevcPmt, dataPacket(256, 0xaa)]);
  const origGet = https.get;
  let sawRange = null;
  https.get = (options, cb) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    setImmediate(() => {
      const res = new EventEmitter();
      res.headers = {};
      res.resume = () => {};
      if (options.path.endsWith('.ts')) {
        sawRange = options.headers && options.headers.Range;
        res.statusCode = 206;
        cb(res);
        // Emit unaligned chunks (100 B + rest) to exercise TS packet re-alignment.
        res.emit('data', segBuf.subarray(0, 100));
        res.emit('data', segBuf.subarray(100));
        res.emit('end');
      } else {
        res.statusCode = 200;
        cb(res);
        res.emit('data', Buffer.from('#EXTM3U\n#EXTINF:6.0,\nhttps://srf1.cache.tv.init7.net/seg1.ts\n'));
        res.emit('end');
      }
    });
    return req;
  };
  try {
    const beforeCount = sockets.length;
    const hlsUrl = 'https://vtvapi03.sys.init7.net/api/live/?channel=srf1';
    const resPromise = new Promise((resolve, reject) => {
      http
        .get(
          {
            host: '127.0.0.1',
            port,
            path: '/info/233.50.230.1:5000?hls=' + encodeURIComponent(hlsUrl),
            agent: false,
          },
          (res) => {
            let body = '';
            res.on('data', (d) => (body += d));
            res.on('end', () => resolve(JSON.parse(body)));
          },
        )
        .on('error', reject);
    });
    await until(() => sockets.length > beforeCount, 'info UDP socket');
    const sock = sockets[sockets.length - 1];
    sock.emit('error', new Error('no multicast route'));
    const json = await resPromise;
    assert.equal(sawRange, 'bytes=0-65535');
    assert.equal(json.source, 'hls');
    assert.deepEqual(json.video, { pid: 256, codec: 'HEVC' });
    assert.deepEqual(
      json.audio.map((a) => [a.pid, a.codec, a.lang]),
      [
        [null, 'AC-3', 'deu'],
        [null, 'AC-3', 'eng'],
      ],
    );
  } finally {
    https.get = origGet;
  }
});
