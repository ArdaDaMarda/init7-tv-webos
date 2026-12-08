# Decisions & findings

Why the app is built the way it is. Everything here was measured on an LG G5 (webOS 26) unless noted.

## The Init7 service

- **Public API, no DRM.** Access is by IP address, no login. The official Android TV app was checked only for endpoints;
  no code from it is used.
- <a name="codecs"></a>**DVB pass-through codecs.** Streams carry broadcast MPEG-2/H.264/HEVC video and MP2/AC-3 audio.
  Browser MSE players (hls.js) can't decode MPEG-2 or MP2, so every URL goes straight to the TV's native `<video>`.
- **Lineup from the M3U.** The multicast address is the only key shared by the M3U, channel API and EPG, so it is the
  channel id everywhere. Init7's Full HD lists upgrade 7 SRG channels.
- **Replay is not built.** It is a paid add-on and the test account has no entitlement; see [API notes](API.md#replay).

## <a name="audio-switching"></a>The LG player can't switch audio tracks

Switching tracks inside the webOS pipeline (`video.audioTracks` or `luna://com.webos.media/selectTrack`) caused silence
and lost A/V sync. Re-testing with precautions (valid `mediaId`, ≥ 3 s playback, one call at a time, `tools/avsync/`):

- on a relay stream `selectTrack` stays in sync (MP2 → MP2 seamless, MP2 ↔ AC-3 with < 2 s of silence);
- on Init7's **HLS** every switch froze the picture for 8 – 12 s on both HLS servers, even with the same codec.

So the app never switches tracks in the player. It reloads through the relay with **only the chosen track** by PMT index
(`/hls?track=<n>` or `/udp/<group>:<port>?track=<n>`), and the player plays that as its default. Missing tracks return
`502`; after two failed starts the player falls back to track 0.

Track labels come from the multicast PMT (`/info`, falling back after 2 s to a 64 KB HLS `Range` probe), because Init7's
HLS strips purpose descriptors (audio description, clean audio). Unknown language codes are shown as sent (e.g. `MIS`),
never guessed.

## <a name="relay"></a>Why a relay, and why on the TV

- **140 of 242 channels are multicast-only** (HLS returns 410), and the web engine can't open `udp://` or `rtp://`
  (eight variants tried). A webOS JS service on the TV joins multicast and serves MPEG-TS on `127.0.0.1:8077`.
- **The relay is also the audio filter:** it drops the other audio PIDs and rewrites the PMT with a new CRC-32.

## Relay tricks

- <a name="buffer-option"></a>**No pre-roll (`bufferingMinTime: 0`).** Relay streams use
  `video/mp2t;mediaOption={"option":{"bufferControl":{"userBufferCtrl":true,"bufferingMinTime":0}}}` (undocumented key
  from `libpf`). Without it, the player shows frame 1 and prerolls ~4 s; with it, playback moves ~0.6 s after frame 1:
  - cold multicast starts (`runningMs`): 5.0 – 6.3 s without → median 3.5 s with (1.6 – 6.6 s; longest on ARD/ZDF due
    to keyframe intervals), no stalls;
  - no effect: `preBufferTime` (minimum 3 s) and `lowDelayMode`; a value of 3000 (seconds) never started.
- **`playing` is not the start.** webOS fires `playing` at the first frame (`readyState` 2), ~0.6 s on HLS; playback
  moves (`runningMs`) at ~1.3 – 1.8 s on HLS. Always measure `runningMs` in `App.startLog`.
- **Empty `<video>` before every relay stream and during retries.** Skipping `attach(null)` saved no start time and once
  left every channel black with a spinner after quick zapping until the app was backgrounded. Retries hold `<video>`
  empty for the full delay (≥ 1 s) on HLS and relay streams alike.
- <a name="stream-buffer"></a>**Burst of the last 6 s.** The relay keeps the current channel's last 6 s (≤ 24 MB, flushed
  in 256 KB batches) and caches its parsed PMT (`feed.pmt`). A multicast reload or `?track=n` switch takes ~1.1 s.
  `feed.pmt` is the first PMT and is not refreshed: scanning every packet for the life of a feed costs CPU on the TV's
  single-threaded Node, track lists rarely change mid-feed, and the app caches `/info` for 30 min anyway. `/info` on a
  just-joined feed waits for that feed's PMT instead of joining a second time. A request waiting for the PMT keeps the
  feed joined (its idle timer is stopped); when the PMT arrives the waiters are answered one at a time, so an `/info`
  answered first can't close the feed under a `?track=n` stream still waiting behind it.
- **`?track=n` on a cold join waits for the first PMT** (normally ~0.1 s, at most 4 s) before answering, like `/hls`
  waits for its first segment, so a missing track still gets `502`. Warm feeds, the normal audio switch, answer at
  once.
- **One join per channel, only the current one.** All connections share a feed; idle feeds close after 10 s (or at once
  when another channel starts). Pre-joining neighbours would burn ~11 Mbit/s continuously: decided against.
- **Answer the probe at once.** webOS opens every stream a second time as a probe and waits for it before starting.
- **Bounded memory.** Clients are dropped at 32 MB backlog (64 MB for `/hls`, whose two FHD start segments are ~40 MB).
  Only IPv4 multicast addresses and `https://*.init7.net` URLs are accepted.

### <a name="hls-relay"></a>Audio switch on HLS channels: `/hls`

The relay fetches Init7's plain MPEG-TS HLS segments, filters them by track index and streams them continuously
(`/hls?track=<n>&url=<playlist>`).

- **Two newest segments at start** (~12 – 18 s behind live): Init7 publishes unevenly (up to 10 s apart); one segment
  froze playback for 6 s.
- **3 s response cache:** avoids re-downloading the segments for the player's probe connection (saved 2.2 – 4 s).
- **Result:** ~1.4 – 1.6 s in HD, ~2 – 2.6 s in Full HD until the picture moves, in sync. A failed segment is retried
  once after 0.3 s, then skipped.
- **Tried and dropped:** parallel segment download (slower: 1.7 vs 1.4 s, FHD 3.1 vs 2.1 s), demand-paced fetches (no
  gain), and keeping a multicast join open alongside HLS (wastes bitrate).

### <a name="hls-fallback"></a>Automatic HLS → Multicast fallback

Init7's HLS recorders occasionally hit a 33-bit PTS wraparound bug (A/V `start_time` off by ~95,360 s ≈ `2^33 / 90000`),
causing webOS `<video>` to freeze or loop while raw multicast stays clean.

- **Trigger:** 2 stuck HLS watchdog ticks (~6 – 9 s) or a 2nd consecutive HLS error switches to `/udp/<stream>` after a
  1 s empty reset.
- **30-min memory:** committed only once `timeupdate` advances (so non-IGMP setups revert to HLS instead of getting
  stuck). Cleared by manual **Reload stream** or 2 later multicast failures.

## App

- **Plain DOM, no framework,** bundled by esbuild for Chrome 68 (webOS 5). Packaged apps have no CORS restrictions.
- **AI Magic Remote first:** no colour or INFO keys, TV grabs GUIDE and AI. `▶` = menu, `◀` = guide (`BACK` returns to
  Now first), `OK` = channel list (virtualized; hold `OK` = favourite), `0` = previous channel.
- **Fast zapping:** presses within 400 ms move only the banner; the stream loads 250 ms after the last press.
- **Long-lived sessions:** guide reloads every 3 h, lineup every 6 h, API calls time out at 15 s with 2 retries, and
  transient refresh failures keep the cached 242-channel lineup and SRG FHD streams.
- **Diagnostics & badges:** `4K`/`FHD`/`HD`/`SD` comes from `<video>.videoHeight`, `HEVC` from `/info`; a multicast-only
  channel with 0 packets after 6 s shows an IGMP hint.
- **No Settings menu or cross-channel audio memory:** filter tabs cover language grouping, and starting on each
  channel's default track (skipping only track-0 audio description like `NAR`) keeps fast live-edge HLS starts.
- **EPG fields are often empty** (credits 19%, age rating 26%; year/pictures never): show only what exists.

## Project

- **Distribution:** Developer Mode sideloading or rooted TVs (LG Content Store is not an option for an unofficial app).
- **Neutral name and id,** no official Init7 assets, streams, broadcast screenshots or telemetry.
- **Desktop Chrome** for UI checks; playback, audio and relay changes always need a real TV.
- **Dependabot alerts on `@webos-tools/cli` are dismissed:** shrinkwrapped dev-only CLI, nothing ships in the `.ipk`.
