# Decisions & findings

Why the app is built the way it is. Everything here was measured on an LG G5 (webOS 26) unless noted.

## The Init7 service

- **Public API, no DRM.** The official Android TV app was inspected only to find its endpoints: a REST API at
  `api.tv.init7.net/api/`, access by IP address, no login. No code from it is used. It is a plain ExoPlayer app with
  no playback tricks worth copying.
- <a name="codecs"></a>**DVB pass-through codecs.** Streams carry the broadcast originals: MPEG-2, H.264 or HEVC video
  with MP2 or AC-3 audio. Browser players (hls.js/MSE) can't decode MPEG-2 or MP2, which is why generic webOS IPTV apps
  fail. The TV's native pipeline can, so the app hands every URL straight to `<video>`.
- **Lineup from the M3U.** The multicast address is the only key shared by the M3U, the channel API and the EPG, so
  it is the channel id everywhere. Init7's Full HD lists replace the stream of 7 SRG channels.
- **Replay is not built.** It is a paid add-on and the test account has no entitlement; see [API notes](API.md#replay).

## <a name="audio-switching"></a>The LG player can't switch audio tracks

Any track switch inside the webOS pipeline, via `video.audioTracks` or LG's `luna://com.webos.media/selectTrack`,
caused silence and lost A/V sync. A re-test with the precautions other webOS players use (valid `mediaId`, ≥ 3 s of
playback, one call at a time, `tools/avsync/`) showed:

- on a relay stream `selectTrack` stays in sync (MP2 → MP2 seamless, MP2 ↔ AC-3 with < 2 s of silence);
- on Init7's **HLS** every switch froze the picture for 8 – 12 s, on both HLS servers, even with the same codec.

So the app never switches tracks in the player. It reloads the stream through the relay with **only the chosen
track** in it, and the player plays that as its default. LG's `selectTrack` is kept only as a fallback when a
multicast channel's PIDs are unknown.

Track labels show only what the broadcaster sends: SRF's `eng` track repeats the German sound outside foreign
productions, and a track without a real language code is shown as its code (e.g. "MIS"), never guessed. Init7's
HLS strips the purpose descriptors (audio description, clean audio), so labels are read from the multicast PMT.

## <a name="relay"></a>Why a relay, and why on the TV

- **140 of the 242 channels are multicast-only** (their HLS URL returns 410), and the TV's web engine can't open
  `udp://` or `rtp://`; eight variants were tried. A small webOS JS service on the TV joins the multicast group and
  serves MPEG-TS on `127.0.0.1:8077`. No extra device or router change is needed, and a relay on the router would not
  be faster.
- **The relay is also the audio switch** (see above): it filters out the other audio PIDs and rewrites the PMT with
  a new CRC.

## Relay tricks

- <a name="buffer-option"></a>**No pre-roll: `bufferingMinTime: 0`.** Relay streams are attached with the type
  `video/mp2t;mediaOption=` + `{"option":{"bufferControl":{"userBufferCtrl":true,"bufferingMinTime":0}}}`. The key
  is undocumented; it is in the strings of the TV's `libpf` (`starfish-media-pipeline`). Without it the player
  shows the first frame and then prerolls ~4 s before its clock runs; with it the clock runs ~0.6 s after the first
  frame. Cold multicast starts, until the clock runs:
  - without: 5.0 – 6.3 s on fast channels;
  - with: median 3.5 s over 20 channels (1.9 – 6.6 s), no `waiting` events or stalls;
  - no effect: `preBufferTime` (seconds, minimum 3) and `lowDelayMode`; a value of 3000 (read as seconds) never
    started;
  - what is left is the join (0.1 – 1.1 s, the same with IGMP snooping on or off in the router) and the wait for
    the first frame, longest on the ARD/ZDF channels (up to ~5 s), probably because of long keyframe intervals;
  - reloads and audio switches (`?audio=`, `/hls`) are neither faster nor slower with it.
- **`playing` is not the start.** On webOS it fires at the first frame (`readyState` 2); the picture moves only
  once `currentTime` advances. `App.startLog` records both (`playingMs`, `runningMs`); use `runningMs`.
- **Empty the player before every relay stream** (`attach(null)`, then the stream). Skipping it saves a second
  `load()` but no measured start time. After it was skipped, quick zapping once left every channel (HLS too) black
  with a spinner for 20+ s, and the retries didn't help. Going to the background (`suspend()` → `attach(null)`)
  fixed it. Not reproduced, so the cause may also be `bufferingMinTime: 0`. As a safety net, a retry (error,
  stall, end) empties the player for its whole delay (≥ 1 s), on HLS and relay streams alike.
- <a name="stream-buffer"></a>**Burst of the last 6 s.** The relay keeps the last 6 s of the current channel
  (≤ 24 MB) and sends them to every new connection at once, so the player has a keyframe and enough data right
  away: a reload or audio switch on a multicast channel takes ~1.1 s until the picture moves, against 2 – 3.5 s for
  a fresh join.
- **One join per channel, only the current one.** All connections share a channel's join; it stays joined 10 s
  after the last connection unless another channel plays. Joining channels in advance (neighbours, or only the
  previous channel) would make zapping fast but costs each channel's bitrate (~11 Mbit/s in HD) the whole time:
  decided against.
- **Answer the probe at once.** The player opens every stream a second time as a short probe and doesn't start
  until it is answered.
- **Never buffer without limit.** The relay writes without pausing the socket and drops a client once 32 MB are
  unread (64 MB for `/hls`); the app's retry reconnects. Only multicast group addresses are accepted.

### <a name="hls-relay"></a>Audio switch on HLS channels: `/hls`

Joining an HLS channel's multicast stream for another track takes ~5 s on the first switch. Instead, the relay
fetches Init7's HLS segments (plain, unencrypted MPEG-TS that carry all tracks), filters them with the same audio
filter and writes them as one endless stream (`/hls?track=<n>&url=<playlist>`).

- **Starts with the two newest segments.** Init7 publishes segments unevenly (sometimes 10 s apart); with one
  segment the player froze for 6 s. Cost: ~12 – 18 s behind live after a switch.
- **Fetched data is shared for 3 s,** so the player's probe doesn't download the segments again (that took 2.2 – 4 s).
- **Track by PMT index, not PID:** HLS is a remux with its own PIDs, and the index matches the player's order.
- A failed segment is tried once more after 0.3 s, then skipped. If the stream fails to start twice, the app falls
  back to the default track. The relay fetches only from `https://*.init7.net`.
- Result: every switch takes ~1.3 s in HD and ~1.9 s in Full HD until the picture moves, in sync. In HD ~0.33 s
  of that comes before the relay's first byte; in Full HD ~0.8 – 1 s is the download of the first ~20 MB segment.
- **Tried and dropped:** downloading the two start segments side by side (slower: 1.7 vs 1.4 s, Full HD 3.1 vs
  2.1 s), fetching the next segment only after the player took the previous one (no gain), and keeping the multicast
  join on all the time (as fast, but costs the bitrate for as long as HLS is watched).

### <a name="hls-fallback"></a>Automatic HLS → Multicast fallback

Init7's live HLS recorders (`ptvrec*glb03.sys.init7.net`) occasionally hit a 33-bit MPEG-TS PTS wraparound bug where
the video and audio timestamps inside the remuxed segments diverge by ~95,360 s (~26.5 h, near `2^33 / 90000`). On
webOS, `<video>` responds with a black screen and spinner, a freeze on the first frame (`readyState` 2, `currentTime`
stuck), or a 5 s playback-and-freeze loop — observed on ProSieben, 3+, 3+ ADRENALIN and 3+ FOCUS while Init7's raw
multicast feeds for the exact same channels stayed clean (`A-V < 1 s`).

All 102 HLS channels have a 1:1 multicast counterpart in the M3U lineup, yet HLS stays the default because it starts in
~0.6 s (vs. ~2 – 3.5 s on multicast) and works on setups without IGMP multicast. To get both fast starts and automatic
recovery:

- **Trigger:** a stalled HLS stream (2 stuck 3 s watchdog ticks, ~6 – 9 s; healthy Init7 HLS advances in < 2 s) or a
  second consecutive HLS error empties `<video>` for 1 s, shows *"HLS stream stalled/failed — switching to multicast…"*
  under the spinner, and switches to `/udp/<stream>` via the relay.
- **30-minute memory:** the per-channel fallback is committed only once multicast playback actually moves (`timeupdate`
  advances), showing *"Switched to multicast for 30 min"* and reporting `Multicast (HLS fallback)` in `Stream info`.
  Zapping away and back within 30 min starts directly on multicast without stalling again; pressing **Reload stream**
  clears the channel's fallback to retry HLS on demand.
- **Safe on non-multicast networks:** if the multicast attempt fails or stalls before moving (e.g. Wi-Fi without IGMP),
  the fallback is discarded immediately and retries stay on HLS instead of bouncing back to unreachable multicast.

## App

- **Plain DOM, no framework,** bundled by esbuild for Chrome 68 (webOS 5). Packaged apps may call the API without CORS.
- **AI Magic Remote first.** The 2025 remote has no colour or INFO keys, and the TV keeps GUIDE and AI. So ▶ opens
  the options menu, ◀ opens the guide (filters and day jump sit on an ▲-reachable toolbar; `BACK` returns to "now"
  before closing), `0` recalls the previous channel, and holding OK toggles a favourite.
- **Virtualized channel list:** only the visible rows plus a small buffer are rendered, avoiding 242 simultaneous logo
  loads on older TVs.
- **Fast zapping:** while presses come within 400 ms only the banner follows; the stream starts 250 ms after the last.
- **The app stays open for days** (TVs suspend apps). Guide blocks are reloaded after 3 h, the lineup every 6 h, and
  every API request gives up after 15 s (with two retries on both JSON and M3U text fetches). Transient lineup refresh
  failures preserve cached SRG Full HD streams and the 242-channel M3U lineup rather than downgrading to 720p or the
  102-channel API fallback.
- **Multicast "no packets" hint:** on setups without IGMP Proxy (e.g. Wi-Fi or unconfigured routers), multicast joins
  succeed silently with 0 packets. After 6 s on a multicast-only channel, if `/stats` reports `packets === 0` (or an
  `addMembership` error), the app pins *"No multicast stream received — check router IGMP settings"* under the spinner
  until playback starts or the channel changes.
- **Live resolution and HEVC badges:** the banner's `4K` / `FHD` / `HD` / `SD` badge comes from the decoded
  `<video>.videoHeight` (not Init7's SRG-FHD list, since other channels like ZDF and 3+ are also 1080), and `HEVC`
  comes from the PMT's video `stream_type` (`/info`, falling back to a 64 KB HTTP `Range` read on the newest HLS
  segment when multicast is unreachable, with remuxed PIDs stripped). Full resolution and codec appear in `Stream info`.
- **No Settings menu or cross-channel audio memory:** filter tabs (`All / ★ / DE / FR / IT / EN / World`) already cover
  language grouping without reordering channel numbers, and always starting on each channel's default audio track
  (skipping only a track-0 audio description track like UK `NAR`) preserves ~0.6 s live-edge starts.
- **EPG fields are often empty** (credits 19%, age rating 26%; year and pictures never), so details show only what
  exists.

## Project

- **Distribution:** sideloading in Developer Mode is the documented way; the app also runs on rooted TVs. The LG
  Content Store is not an option for an unofficial client.
- **Neutral name and id,** no official Init7 assets, streams or broadcast screenshots, no telemetry.
- **Desktop Chrome instead of LG's simulator** for UI work; the simulator has no TV media pipeline either, so
  playback always needs the real TV.
- **Dependabot alerts from LG's `@webos-tools/cli` are dismissed:** it pins its tree with a shrinkwrap, and nothing
  from `node_modules` ships in the `.ipk`.
