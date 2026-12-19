// Relay service hardening: port fallback + concurrent start, /info abort & incremental PMT scan,
// and batched multicast burst delivery.
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { after, before, mock, test } from 'node:test';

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
  // Linux caps the request at net.core.rmem_max and reports it doubled, like the G5 (512 KB max).
  sock.setRecvBufferSize = (n) => (sock.rcvbuf = Math.min(n, 512 * 1024) * 2);
  sock.getRecvBufferSize = () => sock.rcvbuf;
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

// Runs before any other feed exists: the mocked clearInterval can't clear another feed's real interval.
test('a playing feed whose packets stop joins its group again and drops the old buffer', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const addr = '233.50.230.90';
  const requests = [];
  const open = () => {
    const conn = { received: 0, ended: false };
    const req = http.get({ host: '127.0.0.1', port, path: `/udp/${addr}:5000`, agent: false }, (res) => {
      res.on('end', () => (conn.ended = true));
      res.on('data', (d) => (conn.received += d.length));
      res.on('error', () => {});
    });
    req.on('error', () => {});
    requests.push(req);
    return conn;
  };
  try {
    const count = sockets.length;
    const first = open();
    await until(() => sockets.length > count && sockets[sockets.length - 1].joined.length === 1, 'join');
    const sock = sockets[sockets.length - 1];

    // No packet yet: a slow first join is left alone.
    mock.timers.tick(30000);
    assert.equal(sock.joined.length, 1);

    // Packets keep coming: no rejoin.
    for (let i = 0; i < 10; i++) {
      sock.emit('message', dataPacket(272, i));
      mock.timers.tick(500);
    }
    assert.equal(sock.joined.length, 1);
    await until(() => first.received === 10 * 188, 'first packets');

    // 2 s of silence: leave and join on the same socket.
    mock.timers.tick(1500);
    assert.equal(sock.joined.length, 1);
    mock.timers.tick(500);
    assert.deepEqual(sock.joined, [addr, addr]);
    assert.equal(sock.dropped, addr);
    assert.equal(sock.closed, false);

    // Still silent: not again before 15 s, and a failing join doesn't end the feed.
    mock.timers.tick(14500);
    assert.equal(sock.joined.length, 2);
    const join = sock.addMembership;
    sock.addMembership = () => {
      throw new Error('ENODEV');
    };
    mock.timers.tick(500);
    sock.addMembership = join;
    assert.equal(sock.closed, false);
    mock.timers.tick(15000);
    assert.equal(sock.joined.length, 3);

    // A reload gets only what arrives after the gap, then live packets.
    const second = open();
    await new Promise((r) => setTimeout(r, 50));
    let now = Date.now();
    mock.method(Date, 'now', () => now);
    for (let i = 0; i < 2; i++) {
      sock.emit('message', dataPacket(272, i));
      now += 1000;
    }
    await until(() => second.received === 2 * 188, 'packets after the rejoin');
    assert.equal(first.ended, false);

    // The connection from before the gap gets none of them and ends once 2 s are buffered.
    sock.emit('message', dataPacket(272, 2));
    await until(() => first.ended && second.received === 3 * 188, 'end of the old connection');
    assert.equal(first.received, 10 * 188);
    sock.emit('message', dataPacket(272, 3));
    await until(() => second.received === 4 * 188, 'live packets');
    assert.equal(second.ended, false);

    // After the feed closes, its check stops.
    const rejoined = sock.joined.length;
    sock.emit('error', new Error('test'));
    assert.equal(sock.closed, true);
    mock.timers.tick(60000);
    assert.equal(sock.joined.length, rejoined);
  } finally {
    requests.forEach((r) => r.destroy());
    mock.timers.reset();
    mock.restoreAll();
  }
});

// The /stats entry of one joined channel, undefined when it is not joined.
async function feedStats(channel) {
  const st = await new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/stats', agent: false }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve(JSON.parse(body)));
      })
      .on('error', reject);
  });
  return st.feeds.find((f) => f.channel === channel);
}

test('/stats tells a channel that sends only tables from one with picture or sound', async () => {
  const playing = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.71:5000' }, (res) => res.resume());
  playing.on('error', () => {});
  await until(async () => ((await feedStats('233.50.230.71:5000')) || {}).clients === 1, 'playing channel');
  const sock = sockets[sockets.length - 1];
  let feed = await feedStats('233.50.230.71:5000');
  assert.equal(feed.pmt, false);
  assert.equal(feed.avAgoMs, null);

  // Off air: tables and filler only, so the PMT is known but nothing carries picture or sound.
  for (let i = 0; i < 5; i++) sock.emit('message', Buffer.concat([pat, pmt, dataPacket(0x1fff, 0xff)]));
  feed = await feedStats('233.50.230.71:5000');
  assert.equal(feed.pmt, true);
  assert.equal(feed.packets, 5);
  assert.equal(feed.avAgoMs, null);

  // A video packet (PID 272 in the PMT) arrives.
  sock.emit('message', dataPacket(272, 1));
  feed = await feedStats('233.50.230.71:5000');
  assert.ok(feed.avAgoMs >= 0 && feed.avAgoMs < 1000, 'video seen just now: ' + feed.avAgoMs);
  playing.destroy();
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
  // Only 2 datagrams (not 20): PAT then PMT -> immediate JSON reply.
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
  // Nothing else plays: the channel stays joined but idle, so a second /info needs no new join.
  const feed = await feedStats('233.50.230.50:5000');
  assert.equal(feed.idle, true);
  assert.equal(feed.clients, 0);
});

test('/info leaves the channel right away when the client disconnects while another channel plays', async () => {
  const playing = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.52:5000' }, (res) => res.resume());
  playing.on('error', () => {});
  await until(async () => ((await feedStats('233.50.230.52:5000')) || {}).clients === 1, 'playing channel');
  const beforeCount = sockets.length;
  const req = http.get({ host: '127.0.0.1', port, path: '/info/233.50.230.51:5000', agent: false }, () => {});
  req.on('error', () => {});
  await until(() => sockets.length > beforeCount, 'info UDP socket');
  const sock = sockets[sockets.length - 1];
  assert.equal(sock.closed, false);
  req.destroy();
  await until(() => sock.closed, 'socket closed on client abort');
  assert.equal((await feedStats('233.50.230.52:5000')).clients, 1, 'the playing channel stays joined');
  playing.destroy();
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

  // Second client connects with ?track=1 (PID 274) and must receive the whole filtered burst across batches.
  // Kept packets per frame: PAT + PMT + 272 + 274 = 4 * 188 = 752 B -> 350 * 752 = 263,200 B.
  const expected = repeats * 4 * 188;
  let received = Buffer.alloc(0);
  const second = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.60:5000?track=1' }, (res) => {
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
  assert.equal(feedStat.rcvbuf, 1024 * 1024, 'asks for a larger receive buffer than the default');

  first.destroy();
  second.destroy();
  await until(async () => {
    const st = await new Promise((respond) => handlers.stats.start({ respond }));
    return st.clients === 0;
  }, 'clients count returns to 0');
});

test('/udp?track=n waits for the first PMT on a cold join, filters without duplicating packets, and returns 502 on missing track', async () => {
  const beforeCount = sockets.length;
  let status = 0;
  let received = Buffer.alloc(0);
  const cold = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.61:5000?track=1', agent: false }, (res) => {
    status = res.statusCode;
    res.on('data', (d) => (received = Buffer.concat([received, d])));
  });
  cold.on('error', () => {});
  await until(() => sockets.length > beforeCount, 'cold feed UDP socket');
  const sock = sockets[sockets.length - 1];

  // Emit PAT, then PMT + video + both audio tracks in one frame: track 1 (PID 274) must arrive once, not twice.
  const frame = Buffer.concat([pat, pmt, dataPacket(272, 1), dataPacket(273, 2), dataPacket(274, 3)]);
  sock.emit('message', frame);
  await until(() => received.length >= 4 * 188, 'cold filtered frame');
  assert.equal(status, 200);
  assert.equal(received.length, 4 * 188);
  const pids = [];
  for (let i = 0; i + 188 <= received.length; i += 188) {
    pids.push(((received[i + 1] & 0x1f) << 8) | received[i + 2]);
  }
  assert.deepEqual(pids, [0, PMT_PID, 272, 274]);

  // Missing track index on the warm feed returns 502 immediately.
  const missingStatus = await new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/udp/233.50.230.61:5000?track=5', agent: false }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      })
      .on('error', reject);
  });
  assert.equal(missingStatus, 502);

  // Malformed track parameter returns 400.
  const badStatus = await new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/udp/233.50.230.61:5000?track=abc', agent: false }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      })
      .on('error', reject);
  });
  assert.equal(badStatus, 400);

  cold.destroy();
  await until(async () => {
    const st = await new Promise((respond) => handlers.stats.start({ respond }));
    return st.clients === 0;
  }, 'clients count returns to 0 after cold join');
});

test("/info on a just-joined feed waits for that feed's PMT instead of joining a second time", async () => {
  const beforeCount = sockets.length;
  const stream = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.62:5000' }, (res) => res.resume());
  stream.on('error', () => {});
  await until(() => sockets.length > beforeCount, 'feed UDP socket');
  const feedSock = sockets[sockets.length - 1];

  let info = null;
  http
    .get({ host: '127.0.0.1', port, path: '/info/233.50.230.62:5000', agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => (info = JSON.parse(body)));
    })
    .on('error', () => {});
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sockets.length, beforeCount + 1, 'no second multicast socket');
  assert.equal(info, null, 'still waiting for the PMT');

  feedSock.emit('message', Buffer.concat([pat, pmt, dataPacket(272, 1)]));
  await until(() => info, '/info answer from the feed PMT');
  assert.deepEqual(
    info.audio.map((a) => a.pid),
    [273, 274],
  );
  assert.equal(sockets.length, beforeCount + 1);

  stream.destroy();
  await until(async () => {
    const st = await new Promise((respond) => handlers.stats.start({ respond }));
    return st.clients === 0;
  }, 'clients count returns to 0');
});

test('/info waiting on an idle feed stops its idle timer until the PMT arrives, then re-arms it', async () => {
  const feedState = async () => {
    const st = await new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: '/stats', agent: false }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve(JSON.parse(body)));
        })
        .on('error', reject);
    });
    return st.feeds.find((f) => f.channel === '233.50.230.63:5000');
  };
  // A client joins and leaves before any data: the feed stays joined, idle, without a PMT.
  const beforeCount = sockets.length;
  const stream = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.63:5000' }, (res) => res.resume());
  stream.on('error', () => {});
  await until(() => sockets.length > beforeCount, 'feed UDP socket');
  const feedSock = sockets[sockets.length - 1];
  stream.destroy();
  await until(async () => {
    const f = await feedState();
    return f && f.idle && f.clients === 0;
  }, 'idle feed');

  let info = null;
  http
    .get({ host: '127.0.0.1', port, path: '/info/233.50.230.63:5000', agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => (info = JSON.parse(body)));
    })
    .on('error', () => {});
  await until(async () => {
    const f = await feedState();
    return f && !f.idle;
  }, 'idle timer stopped while /info waits');

  feedSock.emit('message', Buffer.concat([pat, pmt]));
  await until(() => info, '/info answer');
  assert.equal(info.audio.length, 2);
  assert.equal(sockets.length, beforeCount + 1);
  const after = await feedState();
  assert.equal(after.idle, true, 'idle timer re-armed after the wait');
});

test('a cold feed with /info and /udp?track=n both waiting keeps the stream after the PMT arrives', async () => {
  const feedState = async () => {
    const st = await new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: '/stats', agent: false }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve(JSON.parse(body)));
        })
        .on('error', reject);
    });
    return st.feeds.find((f) => f.channel === '233.50.230.64:5000');
  };
  // A client joins and leaves before any data, so the feed is joined, idle and without a PMT.
  const beforeCount = sockets.length;
  const opener = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.64:5000' }, (res) => res.resume());
  opener.on('error', () => {});
  await until(() => sockets.length > beforeCount, 'feed UDP socket');
  const feedSock = sockets[sockets.length - 1];
  opener.destroy();
  await until(async () => {
    const f = await feedState();
    return f && f.idle && f.clients === 0;
  }, 'idle feed');

  // /info waits first (adds no client), then /udp?track=1 waits behind it.
  let info = null;
  http
    .get({ host: '127.0.0.1', port, path: '/info/233.50.230.64:5000', agent: false }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => (info = JSON.parse(body)));
    })
    .on('error', () => {});
  await until(async () => {
    const f = await feedState();
    return f && !f.idle;
  }, '/info waiting');
  // Another channel is playing meanwhile, so a feed found without clients or waiters is closed at once.
  const other = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.65:5000' }, (res) => res.resume());
  other.on('error', () => {});
  await until(() => sockets.length > beforeCount + 1, 'other feed UDP socket');
  let received = 0;
  const stream = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.64:5000?track=1' }, (res) => {
    res.on('data', (d) => (received += d.length));
  });
  stream.on('error', () => {});
  await new Promise((r) => setTimeout(r, 50));

  try {
    feedSock.emit('message', Buffer.concat([pat, pmt, dataPacket(272, 1), dataPacket(274, 3)]));
    await until(() => info && received >= 4 * 188, '/info answer and filtered stream data');
    const f = await feedState();
    assert.ok(f, 'the feed is still joined');
    assert.equal(f.clients, 1, 'the /udp client is attached');
    assert.equal(f.idle, false, 'no idle close pending for an active stream');
  } finally {
    // Close the connections even on failure, so a regression fails the run instead of hanging it.
    stream.destroy();
    other.destroy();
  }
  await until(async () => {
    const st = await new Promise((respond) => handlers.stats.start({ respond }));
    return st.clients === 0;
  }, 'clients count returns to 0');
});

test('/hlsinfo reads the PMT with an HLS Range probe, strips remuxed PIDs and never joins multicast', async () => {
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
            path: '/hlsinfo?url=' + encodeURIComponent(hlsUrl),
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
    const json = await resPromise;
    assert.equal(sockets.length, beforeCount, 'no UDP socket opened');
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

test('/info is multicast only: a failed join answers with the error and fetches nothing over HTTPS', async () => {
  const origGet = https.get;
  let httpsCalls = 0;
  https.get = () => {
    httpsCalls++;
    throw new Error('unexpected HTTPS request');
  };
  try {
    const beforeCount = sockets.length;
    const hlsUrl = 'https://vtvapi03.sys.init7.net/api/live/?channel=srf1';
    const resPromise = new Promise((resolve, reject) => {
      http
        .get(
          // A stray ?hls= from an old app is ignored.
          { host: '127.0.0.1', port, path: '/info/233.50.230.2:5000?hls=' + encodeURIComponent(hlsUrl), agent: false },
          (res) => {
            let body = '';
            res.on('data', (d) => (body += d));
            res.on('end', () => resolve(JSON.parse(body)));
          },
        )
        .on('error', reject);
    });
    await until(() => sockets.length > beforeCount, 'info UDP socket');
    sockets[sockets.length - 1].emit('error', new Error('no multicast route'));
    const json = await resPromise;
    assert.equal(json.audio, null);
    assert.match(json.error, /no multicast route/);
    assert.equal(httpsCalls, 0);
  } finally {
    https.get = origGet;
  }
});

// A PES packet carrying `frame` (after a PTS header), as TS packets of `pid`, the first with payload_unit_start.
function pesPackets(pid, frame, size = 368) {
  const data = Buffer.alloc(size, 0);
  Buffer.from([0, 0, 1, 0xc0, 0, 0, 0x80, 0x80, 5, 0x21, 0, 1, 0, 1]).copy(data);
  frame.copy(data, 14);
  const out = [];
  for (let off = 0; off < size; off += 184) {
    const p = Buffer.alloc(188, 0xff);
    Buffer.from([0x47, (off === 0 ? 0x40 : 0) | (pid >> 8), pid & 0xff, 0x10]).copy(p);
    data.copy(p, 4, off, Math.min(size, off + 184));
    out.push(p);
  }
  return Buffer.concat(out);
}
const mp2Header = (mode) => Buffer.from([0xff, 0xfd, 0xc4, mode << 6]); // 256 kbit/s, 48 kHz
// SRF 1's H.264 SPS (1280×720, progressive, 50 fps), in a PES long enough to be read on its own.
const spsPes = (pid) =>
  pesPackets(pid, Buffer.from('00000167640020ac721405005bb011000003000100000300649cb1c3085800', 'hex'), 2208);
const VIDEO_720P50 = { codec: 'H.264', width: 1280, height: 720, scan: 'progressive', fps: 50 };
const getJson = (path) =>
  new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve(JSON.parse(body)));
      })
      .on('error', reject);
  });

test('/measure reads frame headers only from a feed that is playing and never joins a group', async () => {
  const beforeCount = sockets.length;
  const idle = await getJson('/measure/233.50.230.80:5000');
  assert.deepEqual(idle, { audio: null, error: 'not playing' });
  assert.equal(sockets.length, beforeCount, 'no UDP socket opened');

  const client = http.get({ host: '127.0.0.1', port, path: '/udp/233.50.230.81:5000', agent: false }, (res) =>
    res.resume(),
  );
  client.on('error', () => {});
  await until(() => sockets.length > beforeCount, 'feed UDP socket');
  const sock = sockets[sockets.length - 1];
  let answer = null;
  getJson('/measure/233.50.230.81:5000').then((j) => (answer = j));
  // The meter starts with the request: keep the stream flowing until it answers.
  const frame = Buffer.concat([pat, pmt, spsPes(272), pesPackets(273, mp2Header(0)), pesPackets(274, mp2Header(3))]);
  await until(() => {
    sock.emit('message', frame);
    return answer;
  }, '/measure answer');
  assert.equal(sockets.length, beforeCount + 1, 'no second join');
  assert.deepEqual(answer, {
    video: VIDEO_720P50,
    audio: [
      { format: 'MP2', layout: 'stereo', kbps: 256, hz: 48000 },
      { format: 'MP2', layout: 'mono', kbps: 256, hz: 48000 },
    ],
    videoKbps: null, // the first answer, given at once: a bitrate needs a window of 0.8 s
    source: 'multicast',
  });
  client.destroy();
});

test('/hlsmeasure reads the newest segment until every track has a frame, once per segment', async () => {
  const segBuf = Buffer.concat([pat, pmt, spsPes(272), pesPackets(273, mp2Header(1)), pesPackets(274, mp2Header(0))]);
  const origGet = https.get;
  let segRequests = 0;
  let sawRange = null;
  https.get = (options, cb) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    setImmediate(() => {
      const res = new EventEmitter();
      res.headers = {};
      res.resume = () => {};
      if (options.path.endsWith('.ts')) {
        segRequests++;
        sawRange = options.headers && options.headers.Range;
        res.statusCode = 206;
        cb(res);
        res.emit('data', segBuf.subarray(0, 100));
        res.emit('data', segBuf.subarray(100));
        res.emit('end');
      } else {
        res.statusCode = 200;
        cb(res);
        res.emit('data', Buffer.from('#EXTM3U\n#EXTINF:6.0,\nhttps://srf1.cache.tv.init7.net/measure1.ts\n'));
        res.emit('end');
      }
    });
    return req;
  };
  try {
    const beforeCount = sockets.length;
    const path = '/hlsmeasure?url=' + encodeURIComponent('https://vtvapi03.sys.init7.net/api/live/?channel=measure');
    const json = await getJson(path);
    assert.equal(sockets.length, beforeCount, 'no UDP socket opened');
    assert.equal(sawRange, 'bytes=0-2097151');
    assert.deepEqual(json, {
      video: VIDEO_720P50,
      audio: [
        { format: 'MP2', layout: 'joint stereo', kbps: 256, hz: 48000 },
        { format: 'MP2', layout: 'stereo', kbps: 256, hz: 48000 },
      ],
      source: 'hls',
    });
    assert.deepEqual(await getJson(path), json);
    assert.equal(segRequests, 1, 'the same segment is not downloaded twice');
  } finally {
    https.get = origGet;
  }
});
