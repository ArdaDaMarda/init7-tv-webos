// Native webOS media pipeline. The streams are DVB passthrough (MPEG-2/H.264 video,
// MP2/AC-3 audio), which only the TV's hardware player decodes - not hls.js/MSE.
// It plays both HLS and the relay's plain MPEG-TS over HTTP.
import { actions } from './actions.js';
import { streamId } from './channels.js';
import { lunaCall } from './luna.js';
import { relay } from './relay.js';
import { cachedPmtInfo, fetchPmtInfo, labelText, matchesPlayer, trackLabel } from './tracks.js';

const video = document.getElementById('video');
// The relay can deliver an HLS channel with a single audio track (only on the TV, where the relay runs).
const hlsFilter = (ch) => !!ch.hls && !!window.PalmServiceBridge;
let channel = null;
let retries = 0;
let retryTimer = 0;
let lastTime = -1;
let stuckTicks = 0;
let audioApplied = false;
// Audio track handling: switching tracks in the webOS pipeline (audioTracks or LG's selectTrack,
// during playback or right after the start) leads to silence, lost A/V sync or a frozen picture. So a
// non-default track is never switched to: the relay delivers the channel with only that audio track,
// which the player then plays as its default. For an HLS channel the relay fetches Init7's HLS segments
// and keeps the track by its index (/hls?track=<n>); for a multicast-only channel it filters the
// multicast stream by PID (?audio=<pid>). LG's selectTrack remains only as a fallback when a
// multicast-only channel's track PIDs are unknown. The active index is tracked here because
// webOS does not reflect either approach in video.audioTracks.
let audioIndex = 0;
let pendingAudio = null;
let filteredIndex = null; // track delivered alone by the relay in the current stream, if any
let trackLangs = []; // languages of the current channel's audio tracks, kept across reloads
let trackInfo = null; // broadcaster descriptions (incl. PIDs) from the multicast PMT, if they match trackLangs
let videoCodec = null; // video codec from the multicast PMT ('HEVC', 'H.264', 'MPEG-2', ...)
// A single-track stream from the relay that fails to start twice in a row is given up: the channel plays
// its default track instead of retrying a stream that may never come (track gone, relay can't fetch).
const FILTER_ATTEMPTS = 2;
const HLS_FALLBACK_MS = 30 * 60000;
const NO_PACKET_MS = 6000;
const isMulticast = (addr) => /^(22[4-9]|23\d)\.(?:\d{1,3}\.){2}\d{1,3}:\d{1,5}$/.test(addr || '');
const hlsFallback = new Map(); // channel id -> timestamp until which broken HLS is bypassed for multicast
let filterFails = 0;
let filterGaveUp = false; // until the channel changes or a track is chosen by hand
let tryingFallback = false; // multicast fallback in progress, committed once playback actually moves
let fallbackFailed = false; // multicast failed on this tune (e.g. Wi-Fi without IGMP): stay on HLS
let noPacketTimer = 0;
let noMulticast = false;
let lastVia = null;
let onState = () => {};
let onTracks = () => {};

// Start timings for diagnosing slow starts, read over the web inspector as App.startLog: when a start
// was asked for (t0), and how long until the stream was attached, until `playing` fired and until the
// playback clock really ran. webOS fires `playing` at the first frame, which on a live relay stream used
// to come ~4 s before the picture moved, so `runningMs` is the start time that counts. Date.now() is the
// relay's clock too, so the entries line up with its connection log (/stats).
const START_LOG_SIZE = 30;
const startLog = [];
let starting = null; // the newest entry, until its clock runs
let runBase = 0; // currentTime when `playing` fired

function logStart(kind) {
  starting = {
    t0: Date.now(),
    kind,
    channel: channel && channel.id,
    via: null,
    url: null,
    attachMs: null,
    playingMs: null,
    runningMs: null,
  };
  startLog.push(starting);
  if (startLog.length > START_LOG_SIZE) startLog.shift();
}

// Relay streams carry a webOS media pipeline option (undocumented; its keys are in the TV's libpf). By
// default the pipeline prerolls a live stream for ~4 s after the first frame; with a buffering minimum of
// 0 it starts at once: a cold multicast start went from ~5.5 s to ~2.5 s on the G5, without stalls.
const MP2T = 'video/mp2t';
const RELAY_OPTION = { option: { bufferControl: { userBufferCtrl: true, bufferingMinTime: 0 } } };
const relayType = () =>
  window.PalmServiceBridge ? MP2T + ';mediaOption=' + encodeURIComponent(JSON.stringify(RELAY_OPTION)) : MP2T;

function useHlsFallback(ch) {
  if (!ch || !ch.hls || !window.PalmServiceBridge || !isMulticast(streamId(ch))) return false;
  if (tryingFallback && channel === ch) return true;
  const exp = hlsFallback.get(ch.id);
  if (!exp) return false;
  if (Date.now() < exp) return true;
  hlsFallback.delete(ch.id);
  return false;
}

function checkNoPackets(ch) {
  noPacketTimer = 0;
  if (channel !== ch || lastVia !== 'relay' || !relay.isReady()) return;
  fetch(relay.statsUrl())
    .then((r) => r.json())
    .then((st) => {
      if (channel !== ch || lastVia !== 'relay' || (starting && starting.playingMs !== null)) return;
      const feeds = (st && st.feeds) || [];
      const feed = feeds.find((f) => f.channel === streamId(ch));
      if ((feed && feed.packets === 0) || (!feed && /^addMembership:/.test((st && st.lastError) || ''))) {
        noMulticast = true;
        onState('no-multicast');
      }
    })
    .catch(() => {});
}

function attach(url, type) {
  clearTimeout(retryTimer);
  retryTimer = 0;
  clearTimeout(noPacketTimer);
  noPacketTimer = 0;
  lastTime = -1;
  stuckTicks = 0;
  audioApplied = false;
  audioIndex = 0;
  if (url) {
    lastVia =
      type.indexOf(MP2T) !== 0
        ? 'hls'
        : url.indexOf('/hls?') >= 0
          ? 'relay-hls'
          : useHlsFallback(channel)
            ? 'relay-fallback'
            : 'relay';
    if (starting) {
      starting.url = url;
      starting.via = lastVia;
      starting.attachMs = Date.now() - starting.t0;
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
    if (lastVia === 'relay' && window.PalmServiceBridge && channel) {
      const ch = channel;
      noPacketTimer = setTimeout(() => checkNoPackets(ch), NO_PACKET_MS);
    }
  }
}

// HLS where Init7 offers it (fastest start), otherwise multicast through the relay service.
// A channel whose HLS stream stalled/failed falls back to multicast for HLS_FALLBACK_MS.
// A non-default audio track always comes from the relay as the stream's only audio track.
function load() {
  const ch = channel;
  const want = pendingAudio !== null ? pendingAudio : 0;
  const fallback = useHlsFallback(ch);
  const viaHls = want > 0 && !fallback && hlsFilter(ch);
  const pid = !viaHls && want > 0 && trackInfo && trackInfo[want] ? trackInfo[want].pid : null;
  filteredIndex = viaHls || pid ? want : null;
  if (ch.hls && !fallback && !viaHls && !pid) {
    attach(ch.hls, 'application/vnd.apple.mpegurl');
    return;
  }
  // Empty the player before every relay stream. Without this step, quick zapping once left the player
  // black with a spinner, HLS included, until the app went to the background (see DECISIONS.md).
  attach(null);
  relay.ready().then(
    () => {
      if (channel !== ch) return;
      attach(viaHls ? relay.hlsUrl(ch.hls, want) : relay.url(streamId(ch), pid), relayType());
    },
    (e) => {
      console.warn('[init7tv] ' + e.message);
      if (channel === ch) scheduleRetry('relay unavailable');
    },
  );
}

function play(ch, kind) {
  const tune = ch !== channel;
  if (tune) {
    pendingAudio = null; // a menu choice only applies to the channel it was made on
    filterFails = 0;
    filterGaveUp = false;
    tryingFallback = false;
    fallbackFailed = false;
    trackLangs = [];
    trackInfo = null;
    videoCodec = null;
  }
  channel = ch;
  retries = 0;
  noMulticast = false;
  logStart(kind || (tune ? 'tune' : 'reload'));
  onState('loading');
  load();
}

function scheduleRetry(reason) {
  if (!channel || retryTimer) return;
  if (tryingFallback) {
    // Multicast fallback failed before playback moved (e.g. Wi-Fi without IGMP): return to HLS.
    tryingFallback = false;
    fallbackFailed = true;
    hlsFallback.delete(channel.id);
  }
  const canFallback =
    lastVia === 'hls' &&
    !fallbackFailed &&
    !useHlsFallback(channel) &&
    window.PalmServiceBridge &&
    isMulticast(streamId(channel));
  if (canFallback && (reason === 'stalled' || retries >= 1)) {
    tryingFallback = true;
    retries = 0;
    console.warn('[init7tv] HLS ' + reason + ', switching to multicast');
    attach(null);
    onState('fallback', { reason });
    retryTimer = setTimeout(() => {
      logStart('fallback');
      load();
    }, 1000);
    return;
  }
  const delay = Math.min(1000 * 2 ** retries, 15000);
  retries++;
  console.warn('[init7tv] playback ' + reason + ', retry in ' + delay + ' ms');
  if (lastVia === 'relay-fallback' && retries >= 2) hlsFallback.delete(channel.id);
  if (pendingAudio === null && audioIndex) pendingAudio = audioIndex; // keep the chosen track
  if (filteredIndex !== null && !audioApplied && ++filterFails >= FILTER_ATTEMPTS) {
    filterFails = 0;
    filterGaveUp = true;
    pendingAudio = 0;
    actions.toast('Audio track not available, playing the default track');
    onTracks();
  }
  // Empty the player for the whole delay (at least 1 s), not just between two loads. After quick zapping
  // the player once stayed black with a spinner, HLS included, and retries that only swapped the source
  // didn't help. Going to the background, which empties the player, did.
  attach(null);
  onState('retry', { retries, reason, noMulticast });
  retryTimer = setTimeout(() => {
    logStart('retry');
    load();
  }, delay);
}

function tracks() {
  const at = video.audioTracks;
  return at && at.length ? at : null;
}

// Selects a track of the freshly started stream. Track 0 is the stream's default and needs no call.
function selectTrack(i) {
  audioIndex = i;
  if (i === 0) return;
  if (window.PalmServiceBridge && video.mediaId) {
    lunaCall('luna://com.webos.media/selectTrack', { mediaId: video.mediaId, type: 'audio', index: i }).catch((e) =>
      console.warn('[init7tv] selectTrack failed', e),
    );
  } else {
    const at = tracks() || []; // desktop browsers: standard API
    for (let j = 0; j < at.length; j++) at[j].enabled = j === i;
  }
}

const activeIndex = () => Math.min(pendingAudio !== null ? pendingAudio : audioIndex, trackLangs.length - 1);
const labelOf = (i) => trackLabel(trackLangs[i], trackInfo && trackInfo[i]);

function audioInfo() {
  if (!trackLangs.length) return null;
  const i = activeIndex();
  return { index: i + 1, total: trackLangs.length, lang: trackLangs[i], label: labelOf(i) };
}

function isAdTrack(i) {
  const info = trackInfo && trackInfo[i];
  if (info && info.purpose === 'description') return true;
  return /^(nar|qad)$/i.test((info && info.lang) || trackLangs[i] || '');
}

// Track to start with: an explicit choice from the menu on this channel, else the broadcaster's
// default track (skipping track 0 if it is audio description, e.g. UK NAR).
function initialTrack() {
  if (pendingAudio !== null) return Math.min(pendingAudio, trackLangs.length - 1);
  if (filterGaveUp) return 0;
  if (trackLangs.length > 1 && isAdTrack(0)) {
    const main = trackLangs.findIndex((_, i) => !isAdTrack(i) && !(trackInfo && trackInfo[i] && trackInfo[i].purpose));
    return main >= 0 ? main : 0;
  }
  return 0;
}

// Plays track `i` (> 0) of the running channel without a pipeline switch: reload via the relay.
function reloadWithTrack(i) {
  pendingAudio = i;
  logStart('audio');
  onState('loading');
  load();
}

// Fetches the PMT descriptions (video codec and audio tracks); if track `want` (> 0) is waiting
// for them, switches to it.
function loadTrackInfo(ch, want) {
  fetchPmtInfo(streamId(ch), ch.hls).then(
    (info) => {
      if (channel !== ch) return;
      let changed = false;
      const codec = (info && info.video && info.video.codec) || null;
      if (codec && codec !== videoCodec) {
        videoCodec = codec;
        changed = true;
      }
      if (info && matchesPlayer(info.audio, trackLangs)) {
        trackInfo = info.audio;
        changed = true;
        if (want > 0 && audioIndex === 0 && pendingAudio === null) reloadWithTrack(want);
      } else if (want > 0) {
        selectTrack(want); // descriptions don't line up: fall back to LG's (imperfect) selectTrack
      }
      if (changed) onTracks();
    },
    (e) => {
      console.warn('[init7tv] track info unavailable', e);
      if (channel === ch && want > 0) selectTrack(want);
    },
  );
}

video.addEventListener('timeupdate', () => {
  if (starting && starting.playingMs !== null && video.currentTime > runBase + 0.05) {
    starting.runningMs = Date.now() - starting.t0;
    starting = null;
    if (tryingFallback && channel) {
      tryingFallback = false;
      hlsFallback.set(channel.id, Date.now() + HLS_FALLBACK_MS);
      actions.toast('Switched to multicast for 30 min', 3500);
    }
    onTracks();
  }
});
video.addEventListener('loadedmetadata', () => onTracks());

video.addEventListener('playing', () => {
  clearTimeout(noPacketTimer);
  noPacketTimer = 0;
  noMulticast = false;
  if (starting && starting.playingMs === null) {
    starting.playingMs = Date.now() - starting.t0;
    runBase = video.currentTime;
  }
  retries = 0;
  stuckTicks = 0;
  onState('playing');
  if (audioApplied) return;
  audioApplied = true;
  if (filteredIndex !== null) {
    // The relay delivers only the chosen track; trackLangs/trackInfo describe the full stream.
    filterFails = 0;
    audioIndex = filteredIndex;
    pendingAudio = null;
    if (!videoCodec) {
      const cached = cachedPmtInfo(streamId(channel));
      if (cached && cached.video && cached.video.codec) videoCodec = cached.video.codec;
    }
    onTracks();
    return;
  }
  const at = tracks();
  trackLangs = at ? Array.from({ length: at.length }, (_, i) => at[i].language) : [];
  const cached = cachedPmtInfo(streamId(channel));
  if (cached) {
    if (!videoCodec && cached.video && cached.video.codec) videoCodec = cached.video.codec;
    if (!trackInfo && matchesPlayer(cached.audio, trackLangs)) trackInfo = cached.audio;
  }
  const i = initialTrack();
  pendingAudio = null;
  if (i > 0 && (trackInfo || hlsFilter(channel))) {
    reloadWithTrack(i);
    if (!cached && window.PalmServiceBridge) loadTrackInfo(channel, 0); // video codec & labels for the menu
  } else if (i > 0 && !window.PalmServiceBridge) {
    selectTrack(i); // desktop browser: no relay, standard audioTracks API
  } else if (!cached && window.PalmServiceBridge) {
    loadTrackInfo(channel, i); // video codec & labels; switches to track i once its PID is known
  } else if (videoCodec || trackInfo) {
    onTracks();
  }
});

// Plays the given audio track on the current channel by reloading the stream with it (see the note on audioIndex).
function selectAudio(i) {
  if (!channel || i < 0 || i >= trackLangs.length || i === activeIndex()) return;
  filterFails = 0;
  filterGaveUp = false;
  reloadWithTrack(i);
}

function streamInfo() {
  if (!channel) return null;
  const last = startLog[startLog.length - 1];
  const same = last && last.channel === channel.id ? last : null;
  const a = audioInfo();
  return {
    id: channel.id,
    stream: streamId(channel),
    fhd: !!(channel.fhd || channel.stream),
    width: video.videoWidth || 0,
    height: video.videoHeight || 0,
    videoCodec,
    via: lastVia || (channel.hls ? 'hls' : 'relay'),
    runningMs: same ? same.runningMs : null,
    audio: a ? [labelText(a.label), a.label.codec].filter(Boolean).join(' · ') : null,
  };
}
// Capture phase also catches errors from the <source> child, which do not bubble.
video.addEventListener('error', () => scheduleRetry('error'), true);
video.addEventListener('ended', () => scheduleRetry('ended'));

// Stall watchdog: a live stream whose clock stops advancing gets reloaded.
// HLS streams with a multicast fallback switch after 2 stuck ticks (~6–9 s); multicast keeps 4 ticks (12 s).
setInterval(() => {
  if (!channel || retryTimer || document.hidden) return;
  if (video.currentTime !== lastTime) {
    lastTime = video.currentTime;
    stuckTicks = 0;
  } else {
    const limit =
      lastVia === 'hls' && !fallbackFailed && window.PalmServiceBridge && isMulticast(streamId(channel)) ? 2 : 4;
    if (++stuckTicks >= limit) scheduleRetry('stalled');
  }
}, 3000);

export const player = {
  play,
  current: () => channel,
  stop() {
    channel = null;
    attach(null);
  },
  suspend() {
    if (pendingAudio === null && audioIndex) pendingAudio = audioIndex; // restored on resume
    attach(null);
  },
  resume() {
    filterGaveUp = false; // the app was away for a while: try the remembered track again
    tryingFallback = false;
    fallbackFailed = false;
    if (channel) play(channel, 'resume');
  },
  // Restarts the current stream by hand (menu entry), keeping the chosen audio track and retrying HLS.
  reload() {
    if (!channel) return;
    hlsFallback.delete(channel.id);
    tryingFallback = false;
    fallbackFailed = false;
    if (pendingAudio === null && audioIndex) pendingAudio = audioIndex;
    play(channel, 'reload');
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
  audioTracks: () => trackLangs.map((_, i) => ({ index: i, current: i === activeIndex(), label: labelOf(i) })),
  selectAudio,
  streamInfo,
  // Switches to the next audio track (colour-key shortcut); returns the new track's info for a toast.
  cycleAudio() {
    if (trackLangs.length < 2 || !channel) return null;
    selectAudio((activeIndex() + 1) % trackLangs.length);
    return { ...audioInfo(), text: labelText(audioInfo().label) };
  },
};
