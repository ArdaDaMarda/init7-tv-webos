// Native webOS media pipeline. The streams are DVB passthrough (MPEG-2/H.264 video,
// MP2/AC-3 audio), which only the TV's hardware player decodes - not hls.js/MSE.
// It plays both HLS and the relay's plain MPEG-TS over HTTP.
import { actions } from './actions.js';
import { streamId } from './channels.js';
import {
  buildStreamUrl,
  createAttempt,
  createSession,
  HLS_FALLBACK_MS,
  isMulticast,
  nextAfterFailure,
  selectStream,
} from './player-state.js';
import { relay } from './relay.js';
import { cachedPmtInfo, fetchPmtInfo, labelText, matchesPlayer, trackLabel } from './tracks.js';

const video = document.getElementById('video');
const NO_PACKET_MS = 6000;
const START_LOG_SIZE = 30;
const MP2T = 'video/mp2t';
// Relay streams carry a webOS media pipeline option (undocumented; its keys are in the TV's libpf). By
// default the pipeline prerolls a live stream for ~4 s after the first frame; with a buffering minimum of
// 0 it starts at once: a cold multicast start went from ~5.5 s to ~2.5 s on the G5, without stalls.
const RELAY_OPTION = { option: { bufferControl: { userBufferCtrl: true, bufferingMinTime: 0 } } };
const relayType = () =>
  window.PalmServiceBridge ? MP2T + ';mediaOption=' + encodeURIComponent(JSON.stringify(RELAY_OPTION)) : MP2T;

const hlsFallback = new Map(); // channel id -> timestamp until which broken HLS is bypassed for multicast
const startLog = [];
let session = null; // per channel, replaced on every tune
let attempt = createAttempt(); // per attached stream, replaced on every attach
let retryTimer = 0;
let noPacketTimer = 0;
let loadGen = 0;
let onState = () => {};
let onTracks = () => {};

function hasActiveFallback(ch) {
  if (!ch || !ch.hls || !window.PalmServiceBridge || !isMulticast(streamId(ch))) return false;
  const exp = hlsFallback.get(ch.id);
  if (!exp) return false;
  if (Date.now() < exp) return true;
  hlsFallback.delete(ch.id);
  return false;
}

// Start timings for diagnosing slow starts, read over the web inspector as App.startLog: when a start
// was asked for (t0), and how long until the stream was attached, until `playing` fired and until the
// playback clock really ran. webOS fires `playing` at the first frame, so `runningMs` is the start time
// that counts. Date.now() is the relay's clock too, so entries line up with its connection log (/stats).
function logStart(kind) {
  const entry = {
    t0: Date.now(),
    kind,
    channel: session && session.ch.id,
    via: null,
    url: null,
    attachMs: null,
    playingMs: null,
    runningMs: null,
  };
  if (session) session.starting = entry;
  startLog.push(entry);
  if (startLog.length > START_LOG_SIZE) startLog.shift();
}

function checkNoPackets(s) {
  noPacketTimer = 0;
  if (session !== s || s.via !== 'relay' || !relay.isReady()) return;
  fetch(relay.statsUrl())
    .then((r) => r.json())
    .then((st) => {
      if (session !== s || s.via !== 'relay' || (s.starting && s.starting.playingMs !== null)) return;
      const feeds = (st && st.feeds) || [];
      const feed = feeds.find((f) => f.channel === streamId(s.ch));
      if ((feed && feed.packets === 0) || (!feed && /^addMembership:/.test((st && st.lastError) || ''))) {
        s.noMulticast = true;
        onState('no-multicast');
      }
    })
    .catch(() => {});
}

function attach(url, type, via) {
  clearTimeout(retryTimer);
  retryTimer = 0;
  clearTimeout(noPacketTimer);
  noPacketTimer = 0;
  attempt = createAttempt();
  if (url && session) {
    session.via = via;
    if (session.starting) {
      session.starting.url = url;
      session.starting.via = via;
      session.starting.attachMs = Date.now() - session.starting.t0;
    }
  }
  video.pause();
  while (video.firstChild) video.removeChild(video.firstChild);
  video.removeAttribute('src');
  if (url) {
    const source = document.createElement('source');
    source.src = url;
    source.type = type;
    video.appendChild(source);
  }
  video.load();
  if (url) {
    video.play().catch(() => {});
    if (session && via === 'relay' && window.PalmServiceBridge) {
      const s = session;
      noPacketTimer = setTimeout(() => checkNoPackets(s), NO_PACKET_MS);
    }
  }
}

// Audio track handling: never switch tracks inside the webOS pipeline (desync / 8-12 s freeze on HLS).
// Any non-default track is reloaded through the relay by index (/hls?track=n or /udp/...?track=n).
function load() {
  const s = session;
  if (!s) return;
  const gen = ++loadGen;
  const plan = selectStream(s, { hasBridge: !!window.PalmServiceBridge, stream: streamId(s.ch) });
  s.filtered = plan.filtered;
  if (plan.kind === 'hls') {
    attach(plan.url, 'application/vnd.apple.mpegurl', plan.via);
    return;
  }
  // Empty the player before every relay stream. Without this step, quick zapping once left the player
  // black with a spinner, HLS included, until the app went to the background (see DECISIONS.md).
  attach(null);
  relay.ready().then(
    () => {
      if (session !== s || loadGen !== gen) return;
      attach(buildStreamUrl(plan, relay), relayType(), plan.via);
    },
    (e) => {
      console.warn('[init7tv] ' + e.message);
      if (session === s && loadGen === gen) scheduleRetry('relay unavailable');
    },
  );
}

function play(ch, kind) {
  const tune = !session || session.ch !== ch;
  if (tune) {
    session = createSession(ch, hasActiveFallback(ch));
  } else {
    session.failures = 0;
    session.noMulticast = false;
  }
  logStart(kind || (tune ? 'tune' : 'reload'));
  onState('loading');
  load();
}

function scheduleRetry(reason) {
  if (!session || retryTimer) return;
  const step = nextAfterFailure(session, attempt, reason, {
    hasBridge: !!window.PalmServiceBridge,
    canMulticast: isMulticast(streamId(session.ch)),
  });
  Object.assign(session, step.patch);
  if (step.evictFallback) hlsFallback.delete(session.ch.id);
  if (step.toast) actions.toast(step.toast);
  if ('track' in step.patch) onTracks(); // the active track changed: refresh the menu and banner

  if (step.action === 'fallback') {
    console.warn('[init7tv] HLS ' + reason + ', switching to multicast');
    attach(null);
    onState('fallback', { reason });
    retryTimer = setTimeout(() => {
      logStart('fallback');
      load();
    }, step.delay);
    return;
  }

  console.warn('[init7tv] playback ' + reason + ', retry in ' + step.delay + ' ms');
  // Empty the player for the whole delay (at least 1 s), not just between two loads (see DECISIONS.md).
  attach(null);
  onState('retry', { retries: session.failures, reason, noMulticast: session.noMulticast });
  retryTimer = setTimeout(() => {
    logStart('retry');
    load();
  }, step.delay);
}

function tracks() {
  const at = video.audioTracks;
  return at && at.length ? at : null;
}

// Desktop browsers only (no relay): switch tracks through the standard audioTracks API.
function applyNativeTrack(i) {
  const at = tracks() || [];
  for (let j = 0; j < at.length; j++) at[j].enabled = j === i;
}

const activeIndex = () => (session ? Math.min(session.track, session.trackLangs.length - 1) : 0);
const labelOf = (i) => trackLabel(session.trackLangs[i], session.trackInfo && session.trackInfo[i]);

function audioInfo() {
  if (!session || !session.trackLangs.length) return null;
  const i = activeIndex();
  return { index: i + 1, total: session.trackLangs.length, lang: session.trackLangs[i], label: labelOf(i) };
}

function isAdTrack(s, i) {
  const info = s.trackInfo && s.trackInfo[i];
  if (info && info.purpose === 'description') return true;
  return /^(nar|qad)$/i.test((info && info.lang) || s.trackLangs[i] || '');
}

// Skips track 0 if it is audio description (e.g. UK NAR), unless the user chose a track or filtering gave up.
function initialTrack(s) {
  // Clamped: a reloaded stream may report fewer tracks than before.
  if (s.trackChosen || s.filterGaveUp || s.track > 0) return Math.min(s.track, Math.max(0, s.trackLangs.length - 1));
  if (s.trackLangs.length > 1 && isAdTrack(s, 0)) {
    const main = s.trackLangs.findIndex(
      (_, i) => !isAdTrack(s, i) && !(s.trackInfo && s.trackInfo[i] && s.trackInfo[i].purpose),
    );
    return main >= 0 ? main : 0;
  }
  return 0;
}

// Fetches PMT metadata (video codec and audio track labels/descriptors) for display.
function loadTrackInfo(s) {
  fetchPmtInfo(streamId(s.ch), s.ch.hls).then(
    (info) => {
      if (session !== s) return;
      let changed = false;
      const codec = (info && info.video && info.video.codec) || null;
      if (codec && codec !== s.videoCodec) {
        s.videoCodec = codec;
        changed = true;
      }
      if (info && matchesPlayer(info.audio, s.trackLangs)) {
        s.trackInfo = info.audio;
        changed = true;
      }
      if (changed) onTracks();
    },
    (e) => {
      console.warn('[init7tv] track info unavailable', e);
    },
  );
}

video.addEventListener('timeupdate', () => {
  if (!session) return;
  if (session.starting && session.starting.playingMs !== null && video.currentTime > attempt.runBase + 0.05) {
    session.starting.runningMs = Date.now() - session.starting.t0;
    session.starting = null;
    if (session.fallback === 'trying') {
      session.fallback = 'active';
      hlsFallback.set(session.ch.id, Date.now() + HLS_FALLBACK_MS);
      actions.toast('Switched to multicast for 30 min', 3500);
    }
    onTracks();
  }
});
video.addEventListener('loadedmetadata', () => onTracks());

video.addEventListener('playing', () => {
  clearTimeout(noPacketTimer);
  noPacketTimer = 0;
  if (!session) return;
  const s = session;
  s.noMulticast = false;
  if (s.starting && s.starting.playingMs === null) {
    s.starting.playingMs = Date.now() - s.starting.t0;
    attempt.runBase = video.currentTime;
  }
  s.failures = 0;
  attempt.stuckTicks = 0;
  onState('playing');
  if (attempt.audioApplied) return;
  attempt.audioApplied = true;
  if (s.filtered) {
    // The relay delivers only the chosen track; trackLangs/trackInfo describe the full stream.
    s.filterFails = 0;
    if (!s.videoCodec) {
      const cached = cachedPmtInfo(streamId(s.ch));
      if (cached && cached.video && cached.video.codec) s.videoCodec = cached.video.codec;
    }
    onTracks();
    return;
  }
  const at = tracks();
  s.trackLangs = at ? Array.from({ length: at.length }, (_, i) => at[i].language) : [];
  const cached = cachedPmtInfo(streamId(s.ch));
  if (cached) {
    if (!s.videoCodec && cached.video && cached.video.codec) s.videoCodec = cached.video.codec;
    if (!s.trackInfo && matchesPlayer(cached.audio, s.trackLangs)) s.trackInfo = cached.audio;
  }
  const want = initialTrack(s);
  if (want > 0 && window.PalmServiceBridge) {
    s.track = want;
    s.trackChosen = true;
    logStart('audio');
    onState('loading');
    load();
    if (!cached) loadTrackInfo(s); // video codec & labels for the menu
    return;
  }
  if (want > 0) {
    s.track = want;
    s.trackChosen = true;
    applyNativeTrack(want); // desktop browser: no relay
  }
  if (!cached && window.PalmServiceBridge) {
    loadTrackInfo(s); // video codec & labels for display
  } else if (want > 0 || s.videoCodec || s.trackInfo) {
    onTracks();
  }
});

// Plays the given audio track on the current channel by reloading the stream with it
// (on a desktop browser, without the relay, by switching it in the player).
function selectAudio(i) {
  if (!session || i < 0 || i >= session.trackLangs.length || i === activeIndex()) return;
  session.track = i;
  session.trackChosen = true;
  if (!window.PalmServiceBridge) {
    applyNativeTrack(i);
    onTracks();
    return;
  }
  session.filterFails = 0;
  session.filterGaveUp = false;
  logStart('audio');
  onState('loading');
  load();
}

function streamInfo() {
  if (!session) return null;
  const last = startLog[startLog.length - 1];
  const same = last && last.channel === session.ch.id ? last : null;
  const a = audioInfo();
  return {
    id: session.ch.id,
    stream: streamId(session.ch),
    fhd: !!(session.ch.fhd || session.ch.stream),
    width: video.videoWidth || 0,
    height: video.videoHeight || 0,
    videoCodec: session.videoCodec,
    via: session.via || (session.ch.hls ? 'hls' : 'relay'),
    runningMs: same ? same.runningMs : null,
    audio: a ? [labelText(a.label), a.label.codec].filter(Boolean).join(' · ') : null,
  };
}

// Capture phase also catches errors from the <source> child, which do not bubble.
video.addEventListener('error', () => scheduleRetry('error'), true);
video.addEventListener('ended', () => scheduleRetry('ended'));

// Stall watchdog: a live stream whose clock stops advancing gets reloaded.
// HLS streams with a multicast fallback switch after 2 stuck ticks (~6-9 s); multicast keeps 4 ticks (12 s).
setInterval(() => {
  if (!session || retryTimer || document.hidden) return;
  if (video.currentTime !== attempt.lastTime) {
    attempt.lastTime = video.currentTime;
    attempt.stuckTicks = 0;
  } else {
    const limit =
      session.via === 'hls' &&
      session.fallback === 'none' &&
      window.PalmServiceBridge &&
      isMulticast(streamId(session.ch))
        ? 2
        : 4;
    if (++attempt.stuckTicks >= limit) scheduleRetry('stalled');
  }
}, 3000);

export const player = {
  play,
  current: () => (session ? session.ch : null),
  stop() {
    session = null;
    attach(null);
  },
  suspend() {
    attach(null);
  },
  resume() {
    if (!session) return;
    session.filterGaveUp = false; // the app was away for a while: try the remembered track again
    session.fallback = hasActiveFallback(session.ch) ? 'active' : 'none';
    play(session.ch, 'resume');
  },
  // Restarts the current stream by hand (menu entry), keeping the chosen audio track and retrying HLS.
  reload() {
    if (!session) return;
    hlsFallback.delete(session.ch.id);
    session.fallback = 'none';
    play(session.ch, 'reload');
  },
  startLog,
  set onState(fn) {
    onState = fn;
  },
  set onTracks(fn) {
    onTracks = fn;
  },
  // Current audio track as { index, total, lang, label }, or null if the stream reports none.
  audioInfo,
  // All audio tracks of the current channel: [{ index, current, label: { name, purpose, codec } }].
  audioTracks: () =>
    session ? session.trackLangs.map((_, i) => ({ index: i, current: i === activeIndex(), label: labelOf(i) })) : [],
  selectAudio,
  streamInfo,
  // Switches to the next audio track (colour-key shortcut); returns the new track's info for a toast.
  cycleAudio() {
    if (!session || session.trackLangs.length < 2) return null;
    selectAudio((activeIndex() + 1) % session.trackLangs.length);
    return { ...audioInfo(), text: labelText(audioInfo().label) };
  },
};
