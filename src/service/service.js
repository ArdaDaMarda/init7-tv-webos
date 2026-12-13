// Multicast -> HTTP relay (a tiny udpxy) running on the TV as a webOS JS service.
// The web app cannot open udp:// URLs, so it plays http://127.0.0.1:PORT/udp/<group>:<port> instead.
const Service = require('webos-service');
const dgram = require('dgram');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const core = require('./relay-core');
const { backlog, payload, parseUdpPath, createPmtScanner, parsePmt, createAudioFilter, createStreamBuffer } = core;
const { name: SERVICE_ID } = require('./package.json'); // written by the build: <app id>.relay

const PORT = 8077;
// Batch size when flushing the multicast burst buffer to a new client (avoids a single 24 MB Buffer.concat).
const BURST_BATCH = 256 * 1024;
// A player that stops reading while keeping the connection open would make the relay buffer the live
// stream without limit. Past this backlog (about 20 s of HD) the client is dropped; the app reconnects.
const MAX_BACKLOG = 32 * 1024 * 1024;
// Each channel's last few seconds, sent to a new connection in one burst: the player starts ~0.5 s after it
// has ~5 s of video (measured on the TV), so a reload or an audio-track switch starts almost at once.
const BUFFER_MS = 6000;
// Holds 6 s even of a Full HD channel (~27 Mbit/s); stays under MAX_BACKLOG.
const BUFFER_BYTES = 24 * 1024 * 1024;
// After its last connection closes, a channel stays joined this long, so a reconnect finds the buffer. Only
// the current channel is kept: an idle channel is left as soon as another one starts.
const IDLE_MS = 10000;
// A playing channel whose packets stop is joined again: the network can drop the TV's membership while the
// socket still looks joined (after 260 s on the test network). Counted in checks, not clock time, so a clock
// change or a suspended TV doesn't look like silence.
const SILENCE_CHECK_MS = 500;
const SILENT_CHECKS = 4; // 2 s without a packet
// Packets took up to 9.2 s to come back, and leaving again could restart that wait: try again only after 15 s.
const REJOIN_CHECKS = 30;
// A player that continues across the gap runs unevenly until it is reloaded (seen on the TV). So connections
// from before a rejoin get no more packets and are ended once this much is buffered; the app then reloads.
const REJOIN_END_MS = 2000;
// Max wait for the first PMT on a cold /udp?track=n join. The app gives up the track after two failures; the feed
// stays joined in between, so both together (~13 s) cover a slow return to a channel (up to 9.6 s measured).
const UDP_PMT_TIMEOUT_MS = 6000;
const INFO_WAIT_MS = 4000; // max wait for the PMT on an /info multicast lookup
// HLS channels with a single audio track (/hls): the stream starts with the newest two segments (~12 s).
// Init7 publishes segments unevenly, at times 10 s apart, and with one segment the player ran dry (TV test).
const HLS_START_SEGMENTS = 2;
const HLS_POLL_MS = 1000;
const HLS_TIMEOUT_MS = 8000;
const HLS_MAX_FAILURES = 10; // failed requests in a row before the connection is given up
const HLS_RETRY_MS = 300; // a segment that fails is tried once more after this, then skipped
const HLS_MAX_SEGMENT = 48 * 1024 * 1024; // a Full HD segment is ~20 MB
// The first two Full HD segments are ~40 MB, written at once; the player reads them within a moment.
const HLS_MAX_BACKLOG = 64 * 1024 * 1024;
// The player opens each stream a second time as a probe and doesn't start before that is answered (see the
// connection log). Responses are kept this long so the probe gets the same segments without a second download.
const HLS_SEGMENT_TTL = 3000;
const HLS_PLAYLIST_TTL = 500;
const HLS_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const HLS_INFO_BYTES = 64 * 1024; // PAT + PMT sit at the start of every Init7 HLS segment
// Audio frame headers for Stream info (/measure, /hlsmeasure). A feed reads them only while asked: from the
// first request until METER_IDLE_MS after the last, each stream's header at most every METER_EVERY_MS
// (Stream info asks every 5 s).
const METER_EVERY_MS = 4000;
const METER_IDLE_MS = 12000; // Stream info asks every 5 s: two missed requests
const METER_WAIT_MS = 2000; // a new meter waits this long for every track's first frame
// The first frame of each track sits 80 - 400 KB into an HD segment, up to ~600 KB in Full HD (measured).
const HLS_MEASURE_BYTES = 2 * 1024 * 1024;
// Kernel receive buffer of a multicast socket. The default (212 KB on the G5) lasts < 100 ms at 27 Mbit/s and
// overflowed there (UDP RcvbufErrors); Linux caps the request at net.core.rmem_max (512 KB, used doubled).
const UDP_RCVBUF_BYTES = 2 * 1024 * 1024;
const hlsAgent = new https.Agent({ keepAlive: true });
const hlsCache = new Map(); // URL -> { waiters } while loading, then { body, finalUrl, bytes, timer } until TTL
let hlsCacheBytes = 0;
const service = new Service(SERVICE_ID);
const stats = { started: Date.now(), clients: 0, requests: 0, packets: 0, bytes: 0, dropped: 0, lastError: null };
const feeds = new Map(); // '<group>:<port>' -> feed, see openFeed
let server = null;
let listenPort = 0;
let serverWaiters = null; // callbacks waiting while server.listen() is in flight
let keepAlive = null;
let subscribers = 0;

// Connection log for diagnosing slow starts: the last LOG_SIZE requests (except /stats), with the player's
// headers, the time to the first byte, the bytes sent after each BYTES_AT mark, and how the connection ended.
// `t0` is the TV's clock, the same one the app sees, so the records line up with the player's events.
const LOG_SIZE = 30;
const BYTES_AT = [500, 1000, 2000, 3000, 5000];
const connections = [];
let nextId = 1;

function logRequest(req) {
  const rec = {
    id: nextId++,
    t0: Date.now(),
    url: req.url,
    headers: req.headers,
    firstByteMs: null,
    bytes: 0,
    bytesAt: [],
    durationMs: null,
    end: null,
  };
  connections.push(rec);
  if (connections.length > LOG_SIZE) connections.shift();
  return rec;
}

function logData(rec, length) {
  const ms = Date.now() - rec.t0;
  if (rec.firstByteMs === null) rec.firstByteMs = ms;
  // Record the total at each mark that has passed, before this chunk is counted.
  while (rec.bytesAt.length < BYTES_AT.length && ms >= BYTES_AT[rec.bytesAt.length]) rec.bytesAt.push(rec.bytes);
  rec.bytes += length;
}

function logEnd(rec, end) {
  if (rec.end) return;
  rec.end = end;
  rec.durationMs = Date.now() - rec.t0;
}

// One multicast membership per channel, shared by all connections to it, with the channel's recent seconds
// in `buffer` and its parsed PMT in `pmt`. Clients are { send(data), end(reason) }.
function openFeed(group, port) {
  const key = group + ':' + port;
  let feed = feeds.get(key);
  if (feed) {
    clearTimeout(feed.idle);
    feed.idle = null;
    return feed;
  }
  for (const other of feeds.values()) if (!other.clients.size && !other.pmtWaiters.length) closeFeed(other);
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  feed = {
    key,
    group,
    sock,
    packets: 0,
    buffer: createStreamBuffer(BUFFER_MS, BUFFER_BYTES),
    pmt: null,
    pmtScanner: createPmtScanner(),
    pmtWaiters: [],
    clients: new Set(),
    idle: null,
    meter: null, // audio frame headers while Stream info asks for them, see measure()
    meterUntil: 0,
    rcvbuf: 0, // receive buffer the kernel granted (bytes), for /stats
    watch: null, // interval of watchSilence()
    rejoins: 0, // for /stats
    stale: new Set(), // clients from before a rejoin, ended once REJOIN_END_MS are buffered
  };
  feeds.set(key, feed);
  sock.on('message', (buf) => {
    stats.packets++;
    feed.packets++;
    stats.bytes += buf.length;
    const data = payload(buf);
    const now = Date.now();
    feed.buffer.push(data, now);
    if (feed.meter) {
      if (now > feed.meterUntil) feed.meter = null;
      else feed.meter.scan(data, now);
    }
    for (const client of feed.clients) if (!feed.stale.has(client)) client.send(data);
    if (feed.stale.size && feed.buffer.ms() >= REJOIN_END_MS) {
      const stale = feed.stale;
      feed.stale = new Set();
      for (const client of stale) client.end('rejoined');
    }
    if (!feed.pmt) {
      const pmt = feed.pmtScanner(data);
      if (pmt) {
        feed.pmt = pmt;
        feed.pmtScanner = null;
        // One at a time: the waiters still queued keep the feed joined while an earlier one (e.g. /info,
        // which adds no client) re-checks the feed's lifetime. No new waiters arrive once feed.pmt is set.
        while (feed.pmtWaiters.length) feed.pmtWaiters.shift()(pmt);
      }
    }
  });
  sock.on('error', (e) => {
    stats.lastError = String(e);
    closeFeed(feed, 'error');
  });
  // Binding to the group address keeps other groups on the same port out of this socket.
  sock.bind({ port, address: group, exclusive: false }, () => {
    try {
      sock.setRecvBufferSize(UDP_RCVBUF_BYTES);
      feed.rcvbuf = sock.getRecvBufferSize();
    } catch (e) {
      stats.lastError = 'setRecvBufferSize: ' + e; // keeps the default buffer
    }
    try {
      sock.addMembership(group);
    } catch (e) {
      stats.lastError = 'addMembership: ' + e;
      closeFeed(feed, 'join failed');
    }
  });
  watchSilence(feed);
  return feed;
}

// Joins the feed's group again when its packets stop. A feed that never got one is left alone: a first join
// can take several seconds, and the app shows its IGMP hint for it.
function watchSilence(feed) {
  let seen = 0;
  let silent = 0; // checks in a row without a new packet
  feed.watch = setInterval(() => {
    if (feed.packets !== seen) {
      seen = feed.packets;
      silent = 0;
      return;
    }
    if (!seen) return;
    silent++;
    if (silent >= SILENT_CHECKS && (silent - SILENT_CHECKS) % REJOIN_CHECKS === 0) rejoin(feed);
  }, SILENCE_CHECK_MS);
}

function rejoin(feed) {
  feed.rejoins++;
  // A reload must not replay the seconds from before the gap.
  feed.buffer = createStreamBuffer(BUFFER_MS, BUFFER_BYTES);
  feed.stale = new Set(feed.clients);
  try {
    feed.sock.dropMembership(feed.group);
  } catch (e) {
    // not joined, e.g. because the last attempt failed
  }
  try {
    feed.sock.addMembership(feed.group);
  } catch (e) {
    stats.lastError = 'rejoin: ' + e; // e.g. network down; tried again after REJOIN_CHECKS
  }
}

function closeFeed(feed, reason) {
  if (feeds.get(feed.key) !== feed) return;
  feeds.delete(feed.key);
  clearTimeout(feed.idle);
  clearInterval(feed.watch);
  try {
    feed.sock.dropMembership(feed.group);
  } catch (e) {
    // socket may never have joined
  }
  feed.sock.close();
  const waiters = feed.pmtWaiters;
  feed.pmtWaiters = [];
  for (const w of waiters) w(null, reason || 'feed closed');
  for (const client of feed.clients) client.end(reason);
}

function leaveFeed(feed, client) {
  if (client) {
    feed.clients.delete(client);
    feed.stale.delete(client);
  }
  if (feed.clients.size || feed.pmtWaiters.length || feeds.get(feed.key) !== feed) return;
  // Another channel is already playing (a switch, whose new connection came first): leave this one now.
  const switched = Array.from(feeds.values()).some((f) => f !== feed && (f.clients.size || f.pmtWaiters.length));
  if (switched) {
    closeFeed(feed);
    return;
  }
  clearTimeout(feed.idle);
  feed.idle = setTimeout(() => closeFeed(feed), IDLE_MS);
}

// Waits up to `ms` for the feed's first PMT: cb(pmt), or cb(null, reason) on timeout or feed close.
// A waiter keeps the feed joined (its idle timer is stopped until the wait ends). Returns cancel().
function waitForPmt(feed, ms, cb) {
  let waiting = true;
  const finish = (pmt, reason) => {
    if (!waiting) return;
    waiting = false;
    clearTimeout(timer);
    const i = feed.pmtWaiters.indexOf(finish);
    if (i >= 0) feed.pmtWaiters.splice(i, 1);
    if (cb) cb(pmt, reason); // first, so a /udp client can attach before the feed's lifetime is re-checked
    leaveFeed(feed, null);
  };
  clearTimeout(feed.idle);
  feed.idle = null;
  const timer = setTimeout(() => finish(null, 'PMT timeout'), ms);
  feed.pmtWaiters.push(finish);
  return () => {
    cb = null;
    finish();
  };
}

// Shared HTTP MPEG-TS response writer for /udp and /hls: backlog cap, drop accounting,
// connection logging, optional audio filter and idempotent teardown.
function createClientWriter(res, rec, opts) {
  let open = true;
  let started = false;
  let filter = opts.filter || null;
  const close = (end) => {
    logEnd(rec, end || 'client closed');
    if (!open) return;
    open = false;
    stats.clients--;
    if (opts.onClose) opts.onClose();
  };
  const start = () => {
    if (started) return;
    started = true;
    res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-cache', Connection: 'close' });
  };
  stats.clients++;
  res.on('close', () => close());
  return {
    isOpen: () => open,
    setFilter(f) {
      filter = f;
    },
    start,
    write(chunk) {
      if (!open) return false;
      if (backlog(res) > opts.maxBacklog) {
        stats.dropped++;
        stats.lastError = 'client too slow, dropped ' + opts.label;
        close('dropped');
        res.destroy();
        return false;
      }
      const data = filter ? filter(chunk) : chunk;
      if (!data.length) return true;
      start();
      logData(rec, data.length);
      res.write(data); // live stream: never pause the socket, a slow reader just buffers briefly
      return true;
    },
    // Flushes the buffered multicast burst in modest batches to avoid a single 24 MB Buffer.concat
    // (filtered chunk by chunk, as the filter expects whole datagrams).
    writeBurst(chunks, ms) {
      if (!open || !chunks.length) return;
      start();
      let burstBytes = 0;
      let batch = [];
      let batchBytes = 0;
      const flushBatch = () => {
        if (!batch.length) return;
        res.write(batch.length === 1 ? batch[0] : Buffer.concat(batch, batchBytes));
        batch = [];
        batchBytes = 0;
      };
      for (const chunk of chunks) {
        const data = filter ? filter(chunk) : chunk;
        if (!data.length) continue;
        burstBytes += data.length;
        batch.push(data);
        batchBytes += data.length;
        if (batchBytes >= BURST_BATCH) flushBatch();
      }
      flushBatch();
      rec.burstBytes = burstBytes;
      rec.burstMs = ms;
      if (burstBytes) logData(rec, burstBytes);
    },
    fail(status, errorText, end) {
      stats.lastError = errorText;
      if (!started) res.writeHead(status);
      close(end || 'error');
      res.end();
    },
    end(reason) {
      close(reason);
      res.end();
    },
    close,
  };
}

// GET /udp/<group>:<port>[?track=<n>]: relays multicast as HTTP MPEG-TS, starting with a burst
// of the channel's recent seconds. With track > 0, rewrites the PMT and keeps only that audio track.
function serveUdp(target, track, res, rec) {
  const { group, port } = target;
  const feed = openFeed(group, port);
  let client = null;
  let cancelWait = null;
  const writer = createClientWriter(res, rec, {
    maxBacklog: MAX_BACKLOG,
    label: group,
    onClose() {
      if (cancelWait) cancelWait();
      leaveFeed(feed, client);
    },
  });
  const attachFeed = (filter) => {
    if (!writer.isOpen()) return;
    writer.setFilter(filter);
    writer.start();
    writer.writeBurst(feed.buffer.chunks(), feed.buffer.ms());
    client = {
      send: (data) => writer.write(data),
      end: (reason) => writer.end(reason),
    };
    feed.clients.add(client);
    clearTimeout(feed.idle); // an idle close armed while this client waited for the PMT no longer applies
    feed.idle = null;
  };
  if (track === 0) {
    attachFeed(null);
    return;
  }
  const applyPmt = (pmt, reason) => {
    if (!writer.isOpen()) return;
    const audio = pmt && pmt.audio && pmt.audio[track];
    if (!audio) {
      writer.fail(502, 'udp: ' + (reason || 'audio track ' + track + ' not found'));
      return;
    }
    attachFeed(createAudioFilter(audio.pid));
  };
  if (feed.pmt) {
    applyPmt(feed.pmt);
    return;
  }
  cancelWait = waitForPmt(feed, UDP_PMT_TIMEOUT_MS, (pmt, reason) => {
    cancelWait = null;
    applyPmt(pmt, reason);
  });
}

function handle(req, res) {
  stats.requests++;
  if (req.url === '/stats') {
    const open = Array.from(feeds.values()).map((f) => ({
      channel: f.key,
      clients: f.clients.size,
      idle: !!f.idle,
      packets: f.packets,
      bufferedMs: f.buffer.ms(),
      bufferedBytes: f.buffer.bytes(),
      rcvbuf: f.rcvbuf,
      rejoins: f.rejoins,
    }));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify(Object.assign({ now: Date.now(), feeds: open, bytesAtMs: BYTES_AT, connections }, stats)));
    return;
  }
  // Polled while Stream info is open: kept out of the connection log, like /stats.
  const measureTarget = parseUdpPath(req.url, 'measure');
  if (measureTarget) {
    measure(measureTarget, res);
    return;
  }
  const hlsMeasureTarget = core.parseHlsInfoPath(req.url, 'hlsmeasure');
  if (hlsMeasureTarget) {
    measureHls(hlsMeasureTarget.url, res);
    return;
  }
  const rec = logRequest(req);
  res.on('finish', () => logEnd(rec, 'finished'));
  const infoTarget = parseUdpPath(req.url, 'info');
  if (infoTarget) {
    describe(infoTarget, res);
    return;
  }
  const hlsInfoTarget = core.parseHlsInfoPath(req.url);
  if (hlsInfoTarget) {
    describeHls(hlsInfoTarget.url, res);
    return;
  }
  const hlsTarget = core.parseHlsPath(req.url);
  if (hlsTarget) {
    serveHls(hlsTarget, req, res, rec);
    return;
  }
  const target = parseUdpPath(req.url);
  if (!target) {
    res.writeHead(404);
    res.end();
    return;
  }
  const trackMatch = /[?&]track=(\d{1,2})(?:&|$)/.exec(req.url);
  if (/[?&]track=/.test(req.url) && !trackMatch) {
    res.writeHead(400);
    res.end();
    return;
  }
  serveUdp(target, trackMatch ? Number(trackMatch[1]) : 0, res, rec);
}

// HTTPS GET for Init7 hosts: enforces host allowlist, follows up to 3 redirects and applies HLS_TIMEOUT_MS.
// With `onData(chunk)`: streams chunks and stops early as soon as `onData` returns a non-null value.
// Without `onData`: buffers the full response body up to `maxBytes`. Calls cb(err, result, finalUrl).
function httpsGet(url, opts, cb) {
  let done = false;
  const finish = (err, result, finalUrl) => {
    if (done) return;
    done = true;
    cb(err, result, finalUrl === undefined ? url : finalUrl);
  };
  if (!core.allowedHlsUrl(url)) return finish(new Error('host not allowed'));
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return finish(e);
  }
  const reqOpts = {
    hostname: parsed.hostname,
    port: parsed.port || undefined,
    path: parsed.pathname + parsed.search,
    agent: hlsAgent,
    timeout: HLS_TIMEOUT_MS,
  };
  if (opts.range) reqOpts.headers = { Range: opts.range };
  const req = https.get(reqOpts, (r) => {
    const left = opts.redirects === undefined ? 3 : opts.redirects;
    if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && left > 0) {
      r.resume();
      done = true;
      let nextUrl;
      try {
        nextUrl = new URL(r.headers.location, url).href;
      } catch (e) {
        cb(e, null, url);
        return;
      }
      httpsGet(nextUrl, Object.assign({}, opts, { redirects: left - 1 }), cb);
      return;
    }
    const ok = opts.range ? r.statusCode === 200 || r.statusCode === 206 : r.statusCode === 200;
    if (!ok) {
      r.resume();
      finish(new Error('HTTP ' + r.statusCode));
      return;
    }
    const parts = opts.onData ? null : [];
    let size = 0;
    r.on('data', (d) => {
      if (done) return;
      size += d.length;
      if (opts.onData) {
        const hit = opts.onData(d);
        if (hit !== undefined && hit !== null) {
          finish(null, hit);
          req.destroy();
          return;
        }
        if (opts.maxBytes && size >= opts.maxBytes) {
          finish(new Error('response too large'));
          req.destroy();
        }
      } else if (opts.maxBytes && size > opts.maxBytes) {
        req.destroy(new Error('response too large'));
      } else {
        parts.push(d);
      }
    });
    r.on('end', () => finish(null, opts.onData ? null : Buffer.concat(parts)));
    r.on('error', finish);
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', finish);
}

// GET of an Init7 URL into a Buffer: cb(err, body, finalUrl). Follows redirects within Init7's hosts.
function fetchBuffer(url, maxBytes, cb) {
  httpsGet(url, { maxBytes }, cb);
}

function evictHlsCache(url) {
  const entry = hlsCache.get(url);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  if (entry.bytes) hlsCacheBytes -= entry.bytes;
  hlsCache.delete(url);
}

// fetchBuffer, shared between the connections that ask for the same URL within `ttl` ms.
function fetchShared(url, maxBytes, ttl, cb) {
  let entry = hlsCache.get(url);
  if (entry) {
    if (entry.waiters) entry.waiters.push(cb);
    else cb(null, entry.body, entry.finalUrl);
    return;
  }
  entry = { waiters: [cb], bytes: 0, timer: null };
  hlsCache.set(url, entry);
  fetchBuffer(url, maxBytes, (err, body, finalUrl) => {
    const waiters = entry.waiters;
    entry.waiters = null;
    entry.body = body;
    entry.finalUrl = finalUrl;
    if (err) {
      hlsCache.delete(url);
    } else {
      entry.bytes = body.length;
      hlsCacheBytes += entry.bytes;
      entry.timer = setTimeout(() => evictHlsCache(url), ttl);
      for (const [k, v] of hlsCache) {
        if (hlsCacheBytes <= HLS_CACHE_MAX_BYTES) break;
        if (!v.waiters && k !== url) evictHlsCache(k);
      }
    }
    waiters.forEach((w) => w(err, body, finalUrl));
  });
}

// GET /hls?track=<n>&url=<playlist>: an HLS channel as one endless MPEG-TS stream with only audio track
// <n>. Init7's HLS segments are plain MPEG-TS that carry all audio tracks, and the player can't switch
// between them (it freezes, see DECISIONS.md). The segments are fetched here, filtered like the multicast
// stream and joined. A segment brings ~6 s at once, so the player starts as fast as with HLS itself and
// no multicast join is needed. Playback runs ~12 - 18 s behind live.
function serveHls(target, req, res, rec) {
  const seen = new Set();
  let initialized = false;
  let failures = 0;
  let timer = null;
  const writer = createClientWriter(res, rec, {
    maxBacklog: HLS_MAX_BACKLOG,
    label: 'hls',
    onClose() {
      clearTimeout(timer);
    },
  });
  const failed = (err) => {
    stats.lastError = 'hls: ' + err.message;
    if (++failures >= HLS_MAX_FAILURES) writer.fail(502, 'hls: ' + err.message);
    return writer.isOpen();
  };
  const send = (segment) => {
    if (!initialized) {
      if (target.track > 0) {
        const pmt = parsePmt(segment);
        const audio = pmt && pmt.audio[target.track];
        if (!audio) return writer.fail(502, 'hls: audio track ' + target.track + ' not found');
        writer.setFilter(createAudioFilter(audio.pid));
      }
      initialized = true;
      writer.start();
    }
    writer.write(segment);
  };
  const next = (todo, retry) => {
    if (!writer.isOpen()) return;
    if (!todo.length) {
      timer = setTimeout(poll, HLS_POLL_MS);
      return;
    }
    fetchShared(todo[0], HLS_MAX_SEGMENT, HLS_SEGMENT_TTL, (err, segment) => {
      if (!writer.isOpen()) return;
      if (err) {
        if (!failed(err)) return;
        if (!retry) {
          timer = setTimeout(() => next(todo, true), HLS_RETRY_MS);
          return;
        }
      } else {
        failures = 0;
        send(segment);
      }
      next(todo.slice(1));
    });
  };
  const poll = () => {
    fetchShared(target.url, 1024 * 1024, HLS_PLAYLIST_TTL, (err, body, finalUrl) => {
      if (!writer.isOpen()) return;
      if (err) {
        if (failed(err)) timer = setTimeout(poll, HLS_POLL_MS);
        return;
      }
      const urls = core.parsePlaylist(body.toString('utf8'), finalUrl);
      if (!urls.length) {
        if (failed(new Error('empty playlist'))) timer = setTimeout(poll, HLS_POLL_MS);
        return;
      }
      next(core.newSegments(urls, seen, HLS_START_SEGMENTS));
    });
  };
  poll();
}

// Reads the PAT/PMT from the first HLS_INFO_BYTES of an Init7 HLS segment via HTTP Range,
// stopping as soon as the PMT is parsed (even if a server ignores Range and answers 200).
function probeHlsSegment(segUrl, cb) {
  const scan = createPmtScanner();
  let rem = Buffer.alloc(0);
  httpsGet(
    segUrl,
    {
      range: 'bytes=0-' + (HLS_INFO_BYTES - 1),
      maxBytes: HLS_INFO_BYTES,
      onData(d) {
        const buf = rem.length ? Buffer.concat([rem, d]) : d;
        const aligned = buf.length - (buf.length % 188);
        if (aligned > 0) {
          const info = scan(buf.subarray(0, aligned));
          if (info) return info;
        }
        rem = aligned < buf.length ? Buffer.from(buf.subarray(aligned)) : Buffer.alloc(0);
        return null;
      },
    },
    (err, info) => cb(err || (!info ? new Error('no PMT found') : null), info || null),
  );
}

function describeFromHls(hlsUrl, cb) {
  fetchShared(hlsUrl, 1024 * 1024, HLS_PLAYLIST_TTL, (err, body, finalUrl) => {
    if (err) return cb(err, null);
    const urls = core.parsePlaylist(body.toString('utf8'), finalUrl);
    if (!urls.length) return cb(new Error('empty playlist'), null);
    probeHlsSegment(urls[urls.length - 1], (segErr, info) => {
      if (segErr || !info) return cb(segErr || new Error('no PMT found'), null);
      // HLS remuxes PIDs (from 257), so never expose them as multicast PIDs.
      const audio = info.audio ? info.audio.map((a) => Object.assign({}, a, { pid: null })) : null;
      cb(null, { video: info.video, audio, source: 'hls' });
    });
  });
}

// GET /info/<group>:<port>: returns the channel's video and audio streams from its multicast PMT
// ({ video: { pid, codec }, audio: [...] }). Uses the running feed's cached PMT when available, else
// joins the multicast group briefly. Multicast only: HLS channels in HLS mode use /hlsinfo instead.
function describe({ group, port }, res) {
  let closed = false;
  const reply = (result) => {
    if (closed || !result || res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify(result));
  };
  const feed = feeds.get(group + ':' + port);
  if (feed && feed.pmt) {
    reply(feed.pmt);
    return;
  }
  if (feed) {
    // The channel is joined but no PMT has arrived yet: wait for the feed's own PMT instead of joining
    // the group a second time.
    const cancel = waitForPmt(feed, INFO_WAIT_MS, (pmt, reason) =>
      reply(pmt || { audio: null, video: null, error: reason || 'feed closed' }),
    );
    res.on('close', () => {
      closed = true;
      cancel();
    });
    return;
  }
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const scan = createPmtScanner();
  let size = 0;
  let done = false;
  const finish = (result) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    try {
      sock.dropMembership(group);
    } catch (e) {
      // socket may never have joined
    }
    sock.close();
    reply(result);
  };
  const timer = setTimeout(() => finish({ audio: null, video: null, error: 'timeout' }), INFO_WAIT_MS);
  res.on('close', () => {
    closed = true;
    finish(null);
  });
  sock.on('message', (buf) => {
    size += buf.length;
    const info = scan(payload(buf));
    if (info) finish(info);
    else if (size > 4e6) finish({ audio: null, video: null, error: 'no PMT found' });
  });
  sock.on('error', (e) => finish({ audio: null, video: null, error: String(e) }));
  sock.bind({ port, address: group, exclusive: false }, () => {
    try {
      sock.addMembership(group);
    } catch (e) {
      finish({ audio: null, video: null, error: 'addMembership: ' + e });
    }
  });
}

// GET /hlsinfo?url=<playlist>: the same answer as /info, from a 64 KB Range probe of the newest HLS
// segment ({ ..., source: 'hls' }; PIDs are null because HLS remuxes them). Never joins multicast.
function describeHls(url, res) {
  let closed = false;
  res.on('close', () => {
    closed = true;
  });
  describeFromHls(url, (err, info) => {
    if (closed || res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify(info || { audio: null, video: null, error: String((err && err.message) || err) }));
  });
}

function replyJson(res, body) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
  res.end(JSON.stringify(body));
}

// GET /measure/<group>:<port>: the audio frame headers of a channel that is playing over multicast,
// { audio: [{ format, layout, kbps, hz } | null], source: 'multicast' } in PMT order. Never joins a group:
// the feed reads the headers from the packets it receives anyway, for METER_IDLE_MS after each request.
function measure({ group, port }, res) {
  const feed = feeds.get(group + ':' + port);
  if (!feed) return replyJson(res, { audio: null, error: 'not playing' });
  const started = Date.now();
  feed.meterUntil = started + METER_IDLE_MS;
  if (!feed.meter) feed.meter = core.createFrameMeter(METER_EVERY_MS, feed.pmt);
  const check = () => {
    const meter = feed.meter;
    if (meter && !meter.complete() && Date.now() - started < METER_WAIT_MS && feeds.get(feed.key) === feed) {
      setTimeout(check, 100);
      return;
    }
    const result = meter ? meter.result() : { audio: null };
    replyJson(res, Object.assign(result, { source: 'multicast' }, result.audio ? {} : { error: 'no PMT yet' }));
  };
  check();
}

let hlsMeasured = null; // { seg, result } of the last measured HLS segment: a segment is measured once

// GET /hlsmeasure?url=<playlist>: the same answer for HLS, from the start of the newest segment (Range,
// until every track has a frame, at most HLS_MEASURE_BYTES). Never joins multicast.
function measureHls(url, res) {
  fetchShared(url, 1024 * 1024, HLS_PLAYLIST_TTL, (err, body, finalUrl) => {
    if (err) return replyJson(res, { audio: null, error: String(err.message || err) });
    const urls = core.parsePlaylist(body.toString('utf8'), finalUrl);
    if (!urls.length) return replyJson(res, { audio: null, error: 'empty playlist' });
    const seg = urls[urls.length - 1];
    if (hlsMeasured && hlsMeasured.seg === seg) return replyJson(res, hlsMeasured.result);
    const meter = core.createFrameMeter(Infinity);
    let rem = Buffer.alloc(0);
    httpsGet(
      seg,
      {
        range: 'bytes=0-' + (HLS_MEASURE_BYTES - 1),
        maxBytes: HLS_MEASURE_BYTES + 1, // a full 206 answer ends normally; a server ignoring Range stops here
        onData(d) {
          const buf = rem.length ? Buffer.concat([rem, d]) : d;
          const aligned = buf.length - (buf.length % 188);
          if (aligned > 0) meter.scan(buf.subarray(0, aligned), 0);
          rem = aligned < buf.length ? Buffer.from(buf.subarray(aligned)) : Buffer.alloc(0);
          return meter.complete() ? true : null;
        },
      },
      (segErr) => {
        const result = Object.assign(meter.result(), { source: 'hls' });
        if (!result.audio) {
          return replyJson(res, { audio: null, error: String((segErr && segErr.message) || 'no PMT found') });
        }
        // A segment read to its end without a frame of every track is still its full answer; a failed
        // read is measured again on the next request.
        if (!segErr || meter.complete()) hlsMeasured = { seg, result };
        replyJson(res, result);
      },
    );
  });
}

function ensureServer(cb) {
  if (server && listenPort) return cb(null, listenPort);
  if (serverWaiters) {
    serverWaiters.push(cb);
    return;
  }
  serverWaiters = [cb];
  const resolve = (err, port) => {
    const waiters = serverWaiters || [];
    serverWaiters = null;
    waiters.forEach((w) => w(err, port));
  };
  const tryListen = (port, allowFallback) => {
    const srv = http.createServer(handle);
    const onStartupError = (e) => {
      if (allowFallback && e.code === 'EADDRINUSE') {
        tryListen(0, false);
        return;
      }
      stats.lastError = String(e);
      server = null;
      listenPort = 0;
      resolve(e);
    };
    srv.once('error', onStartupError);
    srv.listen(port, '127.0.0.1', () => {
      srv.removeListener('error', onStartupError);
      srv.on('error', (e) => {
        stats.lastError = String(e);
      });
      server = srv;
      listenPort = srv.address().port;
      resolve(null, listenPort);
    });
  };
  tryListen(PORT, true);
}

// The app subscribes to "start"; the open subscription plus an activity keep the service alive
// while the app runs. When the last subscription goes away, the service is allowed to exit.
service.register(
  'start',
  (message) => {
    ensureServer((err, port) => {
      if (err) {
        message.respond({ returnValue: false, errorText: String(err) });
        return;
      }
      if (message.isSubscription) subscribers++;
      if (!keepAlive) {
        service.activityManager.create('relay', (activity) => {
          keepAlive = activity;
        });
      }
      message.respond({ returnValue: true, port, subscribed: !!message.isSubscription });
    });
  },
  () => {
    subscribers = Math.max(0, subscribers - 1);
    if (subscribers > 0) return;
    if (keepAlive) {
      service.activityManager.complete(keepAlive);
      keepAlive = null;
    }
    for (const feed of feeds.values()) closeFeed(feed, 'relay stopped');
    if (server) {
      server.close();
      server = null;
    }
    listenPort = 0;
    serverWaiters = null;
  },
);

service.register('stats', (message) => {
  message.respond(Object.assign({ returnValue: true, listening: !!server, port: listenPort }, stats));
});
