// Pure playback state, stream selection and failure escalation for player.js.
// Kept free of DOM/timer dependencies so every branch can be unit-tested directly.

export const FILTER_ATTEMPTS = 2;
// Seconds of advancing playback after which a stream counts as recovered and the failure count restarts.
// Not `playing`: webOS fires it at the first frame, also on a stream that freezes right after.
export const STABLE_PLAY_S = 10;
export const isMulticast = (addr) => /^(22[4-9]|23\d)\.(?:\d{1,3}\.){2}\d{1,3}:\d{1,5}$/.test(addr || '');

export function createSession(ch) {
  return {
    ch,
    track: 0, // chosen audio track index (0 = broadcaster default)
    remembered: null, // { track, lang } stored for this channel, until checked against its track list
    filtered: false, // the current stream is a single-track stream from the relay
    failures: 0, // consecutive failures without STABLE_PLAY_S of playback in between
    retries: 0, // all retries on this channel since it was tuned (stream info)
    lastRetry: null, // { reason, time } of the latest retry (stream info)
    filterFails: 0, // consecutive start failures on the current filtered track
    via: null, // 'hls' | 'relay-hls' (HLS through the relay) | 'relay' (multicast)
    trackLangs: [], // languages reported by video.audioTracks (full stream)
    langsFromPmt: false, // trackLangs are unknown for this transport (the stream started filtered, or the delivery changed): take the PMT's
    trackInfo: null, // broadcaster PMT descriptions matching trackLangs (display only)
    videoCodec: null, // video codec from the PMT ('HEVC', 'H.264', 'MPEG-2', ...)
    noMulticast: false, // multicast-only channel received 0 UDP packets for 6 s (11 s once multicast has worked)
    silentOnce: false, // the first check found 0 packets, but multicast has worked before: checked once more
    noAv: false, // multicast arrives, but no picture or sound in it for 6 s (the channel sends only tables)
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
    playBase: null, // currentTime at this stream's first `playing`, for STABLE_PLAY_S
    stable: false, // played STABLE_PLAY_S: failures were reset
  };
}

// Decides which delivery path and URL to play for `session`. The transport is the user's choice and never
// changes by itself: HLS where the channel has it, multicast for the rest or when `preferMulticast` is on
// (TV only: without the service bridge there is no relay). A non-default audio track goes through the relay
// on the same transport. Without the bridge (desktop) the player switches tracks through the standard
// audioTracks API instead (player.js).
export function selectStream(session, { hasBridge, stream, preferMulticast }) {
  const { ch, track } = session;
  const useHls = !!ch.hls && !(preferMulticast && hasBridge);
  if (track > 0 && hasBridge) {
    if (useHls) return { kind: 'relay-hls', url: ch.hls, track, via: 'relay-hls', filtered: true };
    return { kind: 'relay-udp', stream, track, via: 'relay', filtered: true };
  }
  if (useHls) return { kind: 'hls', url: ch.hls, track: 0, via: 'hls', filtered: false };
  return { kind: 'relay-udp', stream, track: 0, via: 'relay', filtered: false };
}

export function buildStreamUrl(plan, relayApi) {
  if (plan.kind === 'hls') return plan.url;
  if (plan.kind === 'relay-hls') return relayApi.hlsUrl(plan.url, plan.track);
  return relayApi.url(plan.stream, plan.track);
}

// Single escalation rule after playback error, stall, end or relay failure. Returns { delay, patch } plus,
// only when the chosen track was given up, `gaveUpTrack` (its index). Retries always stay on the same transport.
// 1. A chosen single-track stream that never started -> after FILTER_ATTEMPTS, drop to track 0. Not counted when
//    the relay service itself isn't available: that says nothing about the track.
// 2. Otherwise -> retry with exponential backoff.
export function nextAfterFailure(session, attempt, reason) {
  const delay = Math.min(1000 * 2 ** session.failures, 15000);
  const failures = session.failures + 1;

  if (session.filtered && !attempt.audioApplied && reason !== 'relay unavailable') {
    const filterFails = session.filterFails + 1;
    if (filterFails < FILTER_ATTEMPTS) return { delay, patch: { failures, filterFails } };
    return {
      delay,
      patch: { failures, filterFails: 0, track: 0 },
      gaveUpTrack: session.track,
    };
  }
  return { delay, patch: { failures } };
}
