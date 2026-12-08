// Pure playback state, stream selection and failure escalation for player.js.
// Kept free of DOM/timer dependencies so every branch can be unit-tested directly.

export const FILTER_ATTEMPTS = 2;
export const HLS_FALLBACK_MS = 30 * 60000;
export const isMulticast = (addr) => /^(22[4-9]|23\d)\.(?:\d{1,3}\.){2}\d{1,3}:\d{1,5}$/.test(addr || '');

export function createSession(ch, fallbackActive = false) {
  return {
    ch,
    track: 0, // chosen audio track index (0 = broadcaster default)
    trackChosen: false, // explicit user choice or one-time AD skip already applied
    filtered: false, // the current stream is a single-track stream from the relay
    fallback: fallbackActive ? 'active' : 'none', // 'none' | 'trying' | 'active' | 'failed'
    failures: 0, // consecutive failures on the current delivery mode
    filterFails: 0, // consecutive start failures on the current filtered track
    filterGaveUp: false, // gave up on non-default track until channel change, resume or manual pick
    via: null, // 'hls' | 'relay' | 'relay-hls' | 'relay-fallback'
    trackLangs: [], // languages reported by video.audioTracks (full stream)
    trackInfo: null, // broadcaster PMT descriptions matching trackLangs (display & AD skip only)
    videoCodec: null, // video codec from the PMT ('HEVC', 'H.264', 'MPEG-2', ...)
    noMulticast: false, // multicast-only channel received 0 UDP packets after 6 s
    starting: null, // App.startLog entry of the current start, until its clock runs
  };
}

// State of one attached stream: replaced as a whole on every attach.
export function createAttempt() {
  return {
    lastTime: -1, // stall watchdog
    stuckTicks: 0,
    audioApplied: false, // the `playing` handler has applied the track logic for this stream
    runBase: 0, // currentTime when `playing` fired
  };
}

// Decides which delivery path and URL to play for `session`.
// HLS is preferred for fast starts; a non-default audio track or HLS fallback goes through the relay.
// Track selection here is relay-only: without the TV's service bridge (desktop) the player switches
// tracks through the standard audioTracks API instead (player.js).
export function selectStream(session, { hasBridge, stream }) {
  const { ch, track, fallback } = session;
  const useFallback = fallback === 'trying' || fallback === 'active';
  const hlsAvailable = !!ch.hls && !useFallback;
  if (track > 0 && hasBridge) {
    if (hlsAvailable) return { kind: 'relay-hls', url: ch.hls, track, via: 'relay-hls', filtered: true };
    return { kind: 'relay-udp', stream, track, via: useFallback ? 'relay-fallback' : 'relay', filtered: true };
  }
  if (hlsAvailable) return { kind: 'hls', url: ch.hls, track: 0, via: 'hls', filtered: false };
  return { kind: 'relay-udp', stream, track: 0, via: useFallback ? 'relay-fallback' : 'relay', filtered: false };
}

export function buildStreamUrl(plan, relayApi) {
  if (plan.kind === 'hls') return plan.url;
  if (plan.kind === 'relay-hls') return relayApi.hlsUrl(plan.url, plan.track);
  return relayApi.url(plan.stream, plan.track);
}

// Single escalation rule after playback error, stall, end or relay failure. Returns
// { action: 'retry' | 'fallback', delay, patch } plus, only when they apply, `evictFallback` (forget the
// channel's 30-min HLS fallback) and `toast` (the chosen track was given up).
// 1. A tentative multicast fallback that failed before moving -> back to HLS (keeping the chosen track),
//    without bouncing to multicast again.
// 2. A chosen single-track stream that never started -> after FILTER_ATTEMPTS, drop to track 0.
// 3. HLS that stalled or failed twice (with multicast available) -> try the multicast fallback.
// 4. Otherwise -> retry with exponential backoff (evicting a committed HLS fallback after 2 failures).
export function nextAfterFailure(session, attempt, reason, { hasBridge, canMulticast }) {
  const delay = Math.min(1000 * 2 ** session.failures, 15000);
  const failures = session.failures + 1;

  if (session.fallback === 'trying') {
    return { action: 'retry', delay, patch: { fallback: 'failed', failures }, evictFallback: true };
  }
  if (session.filtered && !attempt.audioApplied) {
    const filterFails = session.filterFails + 1;
    if (filterFails < FILTER_ATTEMPTS) return { action: 'retry', delay, patch: { failures, filterFails } };
    return {
      action: 'retry',
      delay,
      patch: { failures, filterFails: 0, filterGaveUp: true, track: 0 },
      toast: 'Audio track not available, playing the default track',
    };
  }
  const hlsCanFallBack = session.via === 'hls' && session.fallback === 'none' && hasBridge && canMulticast;
  if (hlsCanFallBack && (reason === 'stalled' || session.failures >= 1)) {
    return { action: 'fallback', delay: 1000, patch: { fallback: 'trying', failures: 0 } };
  }
  if (session.via === 'relay-fallback' && failures >= 2) {
    return { action: 'retry', delay, patch: { failures, fallback: 'none' }, evictFallback: true };
  }
  return { action: 'retry', delay, patch: { failures } };
}
