// Client for the bundled relay service (src/service), which turns multicast into HTTP on
// 127.0.0.1 - the TV's web engine cannot open udp:// URLs itself.
import { RELAY_SERVICE } from './config.js';

let port = 0;
let bridge = null;
let waiters = [];

function start() {
  if (bridge || !window.PalmServiceBridge) return;
  bridge = new PalmServiceBridge(); // must stay referenced: it holds the keep-alive subscription
  bridge.onservicecallback = (msg) => {
    let r = {};
    try {
      r = JSON.parse(msg);
    } catch (e) {
      // ignore malformed callbacks
    }
    if (r.returnValue && r.port) {
      port = r.port;
      waiters.forEach((w) => w.resolve());
      waiters = [];
    } else {
      console.warn('[init7tv] relay service failed', msg);
      port = 0;
      bridge = null; // allow a new attempt
      // Fail now instead of at the timeout below; the player's retry starts the service again.
      waiters.forEach((w) => w.reject(new Error('relay service failed')));
      waiters = [];
    }
  };
  bridge.call('luna://' + RELAY_SERVICE + '/start', JSON.stringify({ subscribe: true }));
}

function ready() {
  start();
  if (port) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const w = { resolve, reject };
    waiters.push(w);
    setTimeout(() => {
      waiters = waiters.filter((x) => x !== w);
      reject(new Error('relay service not available'));
    }, 8000);
  });
}

export const relay = {
  start,
  ready,
  isReady: () => !!port,
  // With `track` (> 0), the relay delivers only that audio track (no track switching in the player).
  url: (group, track) => 'http://127.0.0.1:' + port + '/udp/' + group + (track > 0 ? '?track=' + track : ''),
  // An HLS channel with only audio track `track` (index in the stream), fetched and filtered by the relay.
  hlsUrl: (playlist, track) =>
    'http://127.0.0.1:' + port + '/hls?track=' + track + '&url=' + encodeURIComponent(playlist),
  // Track and codec info from the multicast PMT (joins the group briefly if it is not playing).
  infoUrl: (group) => 'http://127.0.0.1:' + port + '/info/' + group,
  // The same info from the newest HLS segment of `playlist`, without touching multicast.
  hlsInfoUrl: (playlist) => 'http://127.0.0.1:' + port + '/hlsinfo?url=' + encodeURIComponent(playlist),
  // Audio frame headers of a channel playing over multicast (Stream info), and the same for HLS.
  measureUrl: (group) => 'http://127.0.0.1:' + port + '/measure/' + group,
  hlsMeasureUrl: (playlist) => 'http://127.0.0.1:' + port + '/hlsmeasure?url=' + encodeURIComponent(playlist),
  statsUrl: () => 'http://127.0.0.1:' + port + '/stats',
};
