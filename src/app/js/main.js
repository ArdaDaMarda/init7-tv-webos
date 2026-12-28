// App entry point: startup, live-TV key handling, number entry, toasts and status messages.
import { actions } from './actions.js';
import { api } from './api.js';
import { banner } from './banner.js';
import { buildLineup, channels } from './channels.js';
import { chlist } from './chlist.js';
import { APP_VERSION, DEFAULT_LANG_ORDER } from './config.js';
import { epg } from './epg.js';
import { guide } from './guide.js';
import { menu } from './menu.js';
import { player } from './player.js';
import { relay } from './relay.js';
import { settings } from './settings.js';
import { retryText } from './status-text.js';
import { KEY as K, KEY_ALIASES } from './util.js';

const toastEl = document.getElementById('toast');
const numEl = document.getElementById('numentry');
const statusEl = document.getElementById('status');
const spinnerEl = document.getElementById('spinner');
const reconnectEl = document.getElementById('reconnect');
let favMode = false;
let prevChannel = null;
let toastTimer = 0;
let spinnerTimer = 0;
let numBuf = '';
let numTimer = 0;
const PRUNE_MS = 3600000;
const LINEUP_MS = 6 * 3600000;
const AUTH_RETRY_MS = 60000;
let lastPrune = Date.now();
let lastLineup = Date.now();
let startTimer = 0;
let startRunning = false;
let authDenied = false;
let epgPending = null;
// Fast zapping: the first press switches at once; while presses keep coming, only the banner follows
// and the stream starts once they pause, so the channels in between are never loaded.
const ZAP_BURST = 400;
const ZAP_SETTLE = 250;
let zapTarget = null;
let zapTimer = 0;
let lastZap = 0;

function toast(msg, ms = 2500) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), ms);
}

const status = {
  show(msg) {
    statusEl.textContent = msg;
    statusEl.classList.remove('hidden');
  },
  hide: () => statusEl.classList.add('hidden'),
};

player.onState = (s, detail) => {
  clearTimeout(spinnerTimer);
  const text =
    s === 'no-multicast'
      ? retryText({ ...detail, noMulticast: true })
      : s === 'no-av'
        ? retryText({ ...detail, noAv: true })
        : s === 'retry' && retryText(detail);
  if (s === 'playing') {
    spinnerEl.classList.add('hidden');
    banner.refresh();
  } else if (s === 'running') {
    // The hint stays until the clock moves: webOS fires `playing` at the first frame, also on a stream that
    // freezes right after (the HLS PTS bug), where the hint matters most.
    reconnectEl.classList.add('hidden');
  } else if (s === 'no-multicast' || s === 'no-av' || (s === 'retry' && (detail.noMulticast || detail.noAv))) {
    spinnerEl.classList.remove('hidden');
    reconnectEl.textContent = text;
    reconnectEl.classList.remove('hidden');
  } else {
    spinnerTimer = setTimeout(() => spinnerEl.classList.remove('hidden'), 1200);
    if (text) {
      reconnectEl.textContent = text;
      reconnectEl.classList.remove('hidden');
    } else {
      reconnectEl.classList.add('hidden');
    }
  }
};
player.onTracks = () => {
  menu.refresh();
  banner.refresh();
};

function activeList() {
  const favs = channels.favourites();
  return favMode && favs.length ? favs : channels.all();
}

function tune(ch, opts = {}) {
  if (!ch) return;
  cancelNumber();
  clearTimeout(zapTimer);
  zapTimer = 0;
  zapTarget = null;
  reconnectEl.classList.add('hidden');
  const cur = player.current();
  if (cur && cur.id !== ch.id) prevChannel = cur.id;
  if ('favMode' in opts) favMode = opts.favMode;
  settings.set('lastChannel', ch.id);
  // Choosing the channel that already plays only shows its banner; one that hangs or retries starts anew.
  if (!player.isPlaying(ch)) player.play(ch);
  banner.show(ch);
}

actions.tune = tune;
actions.toast = toast;
actions.previousChannel = () => (prevChannel ? channels.byId(prevChannel) : null);
actions.tunePrevious = () => {
  const prev = actions.previousChannel();
  if (prev) tune(prev);
};
actions.openGuide = () => {
  banner.hide();
  guide.show(favMode);
};
actions.isFavMode = () => favMode && channels.favourites().length > 0;

function zap(dir) {
  const list = activeList();
  if (!list.length) return;
  const cur = zapTarget || player.current();
  const i = cur ? list.findIndex((c) => c.id === cur.id) : -1;
  const next = list[(i + dir + list.length) % list.length];
  const now = Date.now();
  const burst = zapTimer || now - lastZap < ZAP_BURST;
  lastZap = now;
  if (!burst) {
    tune(next);
    return;
  }
  zapTarget = next;
  banner.show(next);
  clearTimeout(zapTimer);
  zapTimer = setTimeout(() => tune(zapTarget), ZAP_SETTLE);
}

function cancelNumber() {
  if (!numBuf) return;
  clearTimeout(numTimer);
  numTimer = 0;
  numBuf = '';
  numEl.classList.add('hidden');
}

function commitNumber() {
  clearTimeout(numTimer);
  numTimer = 0;
  const n = Number(numBuf);
  numBuf = '';
  numEl.classList.add('hidden');
  const ch = channels.all()[n - 1];
  if (ch) tune(ch, { favMode: false });
  else toast(`Channel ${n} does not exist`);
}

function digit(d) {
  numBuf = (numBuf + d).slice(-3);
  numEl.textContent = numBuf;
  numEl.classList.remove('hidden');
  clearTimeout(numTimer);
  // Switch right away once no longer number is possible.
  if (Number(numBuf) * 10 > channels.all().length) commitNumber();
  else numTimer = setTimeout(commitNumber, 1500);
}

const ZAP_KEYS = [K.UP, K.DOWN, K.CH_UP, K.CH_DOWN];

function liveKey(k) {
  switch (k) {
    case K.UP:
    case K.CH_UP:
      zap(1);
      break;
    case K.DOWN:
    case K.CH_DOWN:
      zap(-1);
      break;
    case K.OK:
      banner.hide();
      chlist.show(favMode);
      break;
    // GUIDE never reaches the app on webOS 25 (the TV opens its own guide), so ◀ opens ours.
    case K.LEFT:
      actions.openGuide();
      break;
    case K.RIGHT:
      menu.show();
      break;
    case K.INFO:
      banner.toggleDetails();
      break;
    case K.GUIDE:
    case K.BLUE:
      actions.openGuide();
      break;
    case K.GREEN: {
      const a = player.cycleAudio();
      toast(a ? `Audio ${a.index}/${a.total}: ${a.text}` : 'No other audio tracks');
      break;
    }
    case K.RED: {
      const ch = player.current();
      if (ch) {
        toast((channels.toggleFav(ch.id) ? 'Added to' : 'Removed from') + ' favourites: ' + ch.name);
        banner.refresh();
      }
      break;
    }
    case K.BACK:
      if (banner.visible()) banner.hide();
      // The TV's own "exit the app?" popup (webOS 6+; webOS 5 opens Home instead), as webOSTV.js calls it.
      else if (window.PalmSystem && window.PalmSystem.platformBack) window.PalmSystem.platformBack();
      else window.close();
      break;
    default:
      return false;
  }
  return true;
}

function dispatch(k) {
  const d = k >= 48 && k <= 57 ? k - 48 : k >= 96 && k <= 105 ? k - 96 : -1;
  if (guide.visible()) return guide.onKey(k);
  if (chlist.visible()) return chlist.onKey(k);
  if (menu.visible()) return menu.onKey(k);
  if (authDenied) {
    if (k === K.OK) {
      start();
      return true;
    }
    return k === K.BACK ? liveKey(k) : true;
  }
  // Any other key applies to the channel just zapped to. Switching later would show its banner behind the list and
  // drop a digit typed meanwhile.
  if (zapTimer && !ZAP_KEYS.includes(k)) tune(zapTarget);
  if (d >= 0) {
    // Pressing 0 on its own recalls the previous channel; 10, 20, 100 still work normally.
    if (d === 0 && !numBuf) {
      if (actions.previousChannel()) actions.tunePrevious();
      else toast('No previous channel');
      return true;
    }
    digit(d);
    return true;
  }
  if (numBuf) {
    // The on-screen 123 keypad sends OK after the digits: switch right away instead of opening the list.
    if (k === K.OK) {
      commitNumber();
      return true;
    }
    if (k === K.BACK) {
      cancelNumber();
      return true;
    }
    cancelNumber();
  }
  return liveKey(k);
}

// Recent key codes, readable over the web inspector to map unknown remote buttons.
const keyLog = [];

// In the channel list OK acts on release, so holding it can toggle the favourite instead.
const HOLD_MS = 700;
let okHold = null;
let okDown = false; // OK is physically held (repeats arrive as further keydowns)

function cancelOkHold() {
  if (!okHold) return;
  clearTimeout(okHold.timer);
  okHold = null;
}

document.addEventListener('keydown', (e) => {
  const k = KEY_ALIASES[e.keyCode] || e.keyCode;
  keyLog.push(e.keyCode + (e.key ? ' ' + e.key : ''));
  if (keyLog.length > 40) keyLog.shift();

  const okContinued = k === K.OK && okDown;
  okDown = k === K.OK; // any other key means OK was released, even if its keyup got lost
  if (k !== K.OK) cancelOkHold();
  if (k === K.OK && chlist.visible()) {
    e.preventDefault();
    // Ignore repeats of a press that began before the list opened.
    if (!okHold && !okContinued) {
      okHold = { fired: false };
      okHold.timer = setTimeout(() => {
        if (!okHold || !chlist.visible()) {
          okHold = null;
          return;
        }
        okHold.fired = true;
        chlist.toggleFav();
      }, HOLD_MS);
    }
    return;
  }
  // Holding OK in the guide must not open and close a programme's details, or run through the evenings.
  if (okContinued && guide.visible()) {
    e.preventDefault();
    return;
  }
  if (dispatch(k)) e.preventDefault();
});

document.addEventListener('keyup', (e) => {
  if ((KEY_ALIASES[e.keyCode] || e.keyCode) !== K.OK) return;
  okDown = false;
  if (!okHold) return;
  clearTimeout(okHold.timer);
  const wasHold = okHold.fired;
  okHold = null;
  if (!wasHold && chlist.visible()) chlist.onKey(K.OK);
});

// Magic Remote scroll wheel: up/down in lists, channel switching in live TV.
let lastWheel = 0;
document.addEventListener('wheel', (e) => {
  const live = !guide.visible() && !chlist.visible() && !menu.visible();
  const now = Date.now();
  if (now - lastWheel < (live ? 400 : 120) || !e.deltaY) return;
  lastWheel = now;
  dispatch(e.deltaY > 0 ? K.DOWN : K.UP);
});

document.getElementById('video').addEventListener('click', () => {
  if (chlist.visible()) chlist.hide();
  else if (menu.visible()) menu.hide();
  else if (guide.visible()) guide.hide();
  else if (player.current()) banner.show(player.current());
});

// Switch broken channel logo images to their text monogram fallback (img errors do not bubble).
document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (img && img.tagName === 'IMG' && img.parentElement && img.parentElement.classList.contains('logo')) {
      img.parentElement.classList.add('fallback');
    }
  },
  true,
);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    // Coming back shows the channel's banner, not a list or guide from hours ago; Stream info would keep measuring.
    [guide, chlist, menu, banner].forEach((w) => w.hide());
    player.suspend();
    return;
  }
  player.resume(); // also without a channel: allows streams again
  if (authDenied) {
    start();
  } else {
    if (player.current()) banner.show(player.current());
    housekeep();
  }
});

window.addEventListener('online', () => {
  if (document.hidden) return;
  if (authDenied || !player.current() || startTimer) start();
  else housekeep();
});

epg.onChange(() => {
  banner.refresh();
  chlist.refresh();
  guide.refresh();
});

function startChannel() {
  return channels.byId(settings.get('lastChannel')) || channels.all()[0];
}

async function loadChannels() {
  const [apiChannels, m3u, fhd] = await Promise.all([
    api.channels(DEFAULT_LANG_ORDER),
    api.m3u().catch((e) => {
      console.warn('[init7tv] M3U not available, showing HLS channels only', e);
      return '';
    }),
    api.fhd(),
  ]);
  const prev = channels.all();
  if (!m3u && prev.length > apiChannels.length) throw new Error('M3U unavailable; keeping cached lineup');
  const list = buildLineup(m3u, apiChannels, fhd, prev);
  if (!list.length) throw new Error('empty channel list');
  channels.set(list);
  settings.set('lineup', list);
  const cur = player.current();
  if (cur) player.refreshChannel(channels.byId(cur.id));
}

// Fetch the current 6-hour block first so the banner and channel list populate right away,
// then prefetch the next one for the coming 6 h. Past blocks (~3 MB each) are left to the guide, which loads what
// it shows; programmes still running since the last block come with the current one.
function epgWindow() {
  if (epgPending) return epgPending;
  const now = Date.now();
  const clear = () => {
    epgPending = null;
  };
  epgPending = epg
    .ensure(now, now + 1)
    .then(() => epg.ensure(now, now + 6 * 3600000))
    .then(clear, clear);
  return epgPending;
}

function scheduleStart(ms) {
  clearTimeout(startTimer);
  startTimer = setTimeout(() => {
    startTimer = 0;
    if (!document.hidden) start();
  }, ms);
}

async function start() {
  if (startRunning) return;
  startRunning = true;
  clearTimeout(startTimer);
  startTimer = 0;
  try {
    relay.start();
    // Start the last channel from cache immediately; the network checks run alongside.
    const cached = settings.get('lineup');
    if (cached && cached.length && !player.current() && !authDenied) {
      channels.set(cached);
      tune(startChannel());
    }

    // The guide data needs neither the authorisation check nor the lineup, so all three load side by side.
    if (!authDenied) epgWindow();
    const lineup = authDenied ? null : loadChannels();
    if (lineup) lineup.catch(() => {}); // awaited below; this only avoids an unhandled rejection if the check fails first

    try {
      const auth = await api.allowed();
      if (!auth.allowed) {
        authDenied = true;
        player.stop();
        banner.hide();
        status.show(
          `This connection (${auth.ip}) is not authorised for Init7 TV7.\nIt only works on an Init7 internet connection.\nRetrying automatically — press OK to retry now.`,
        );
        scheduleStart(AUTH_RETRY_MS);
        return;
      }
      authDenied = false;
      await (lineup || loadChannels());
      lastLineup = Date.now();
    } catch (e) {
      console.warn('[init7tv] start failed', e);
      if (!player.current()) status.show('Init7 TV server not reachable.\nRetrying…');
      scheduleStart(10000);
      return;
    }
    status.hide();
    const cur = player.current();
    const fresh = cur && channels.byId(cur.id);
    if (!fresh || fresh.hls !== cur.hls || fresh.stream !== cur.stream) tune(fresh || startChannel());
    epgWindow(); // no-op unless the first attempt failed or was skipped while authDenied
  } finally {
    startRunning = false;
  }
}

// Housekeeping: clock/progress refresh, keep the EPG ahead of "now", reload the lineup.
// Paused while hidden so backgrounded TVs don't pull EPG/lineup data; runs immediately on resume.
function housekeep() {
  if (document.hidden || authDenied) return;
  banner.refresh();
  guide.refresh();
  const now = Date.now();
  epgWindow();
  if (now - lastPrune >= PRUNE_MS) {
    lastPrune = now;
    epg.prune();
  }
  if (now - lastLineup >= LINEUP_MS) {
    lastLineup = now;
    loadChannels().catch((e) => console.warn('[init7tv] channel refresh failed', e));
  }
}

setInterval(housekeep, 30000);

// Debug handle for the web inspector (see CONTRIBUTING.md → Debugging).
window.App = { version: APP_VERSION, player, channels, epg, settings, keyLog, startLog: player.startLog, tune };

start();
