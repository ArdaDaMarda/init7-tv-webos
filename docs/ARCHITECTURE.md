# Architecture

```
                    ┌────────────────────────── LG TV (webOS) ──────────────────────────┐
 api.tv.init7.net ──┤ web app (src/app, bundled)                                        │
  channels, EPG,    │   ├─ HLS (Prefer multicast off) ─► <video> (native pipeline)      │
  HLS playlists     │   ├─ multicast ─► http://127.0.0.1:8077/udp/<group>:<port>        │
                    │   │   (multicast-only channels; every channel with it on)         │
                    │   ├─ other audio track ─► …/hls?track=<n>&url=<playlist>          │
                    │   │                        …/udp/<group>:<port>?track=<n>         │
                    │   └─ PMT info ──────────► …/hlsinfo?url=<playlist>                │
                    │                            …/info/<group>:<port>                  │
                    │                                   │                               │
 api.init7.net ─────┤                     relay service (src/service, Node.js)          │
  tvchannels.m3u    │                joins the multicast group, serves/filters MPEG-TS; │
                    │                fetches HLS segments for a single audio track      │
                    └───────────────────────────────────┬───────────────────────────────┘
                                                        │ IGMP join / UDP multicast
                                                  Init7 multicast 233.50.230.x:5000
```

Each channel plays over one transport, and its audio switch and PMT info use the same one: `/hls` and `/hlsinfo` for
HLS, `/udp` and `/info` for multicast. Nothing falls back from one to the other
([delivery mode](DECISIONS.md#delivery-mode)). The reasons behind each part are in
[Decisions & findings](DECISIONS.md).

## App (`src/app/js`)

- **Startup** (`main.js`): plays the cached lineup's last channel at once; the access check, lineup reload and
  guide load run side by side.
- **Lineup** (`channels.js`): the M3U gives all 242 channels in order; the channel API adds HLS URLs for 102 and the
  SRG Full HD lists upgrade 7 channels. They are joined by multicast address, which is the channel id everywhere. Text
  and JSON fetches retry twice, and transient failures preserve previously cached FHD streams and the 242-channel M3U
  lineup.
- **EPG** (`epg.js`): all channels in 6-hour blocks, loaded around "now" and wherever the guide scrolls (6 days
  either way), reloaded after 3 h. Past blocks are kept 6.5 days ([guide data](DECISIONS.md#guide-data)).
- **Playback** (`player.js`, `player-state.js`): `player-state.js` holds the pure state (a session per channel, an
  attempt per attached stream), URL selector and failure escalation rule; `player.js` wires `<video>` events and
  timers. HLS goes straight to `<video>`, multicast through the relay with `bufferingMinTime: 0`. The transport is the
  user's choice (**Prefer multicast**, stored in `settings.js`) and never changes by itself: a watchdog reloads stalled
  streams (12 s) with backoff on the same transport; the failure count resets only after 10 s of playback. The status
  line under the spinner (`status-text.js`) names the cause (IGMP, a channel without picture or sound, relay service,
  repeated HLS failures) and points to
  **Prefer multicast** where the other transport exists. `App.startLog` records the timing of every start.
- **Audio** (`player.js`, `tracks.js`, `audio-memory.js`): another track always reloads through the relay by track index (`/hls?track=<n>`
  or `/udp/<group>:<port>?track=<n>`). After two failed starts the player falls back to the default track. The
  chosen track is stored per channel and used from the first load on the next visit
  ([audio memory](DECISIONS.md#audio-memory)). `/info` (multicast) or `/hlsinfo` (HLS delivery) feeds the track list and
  display metadata (video codec, broadcaster labels), cached 30 min per source.
- **UI:** each overlay (`banner`, `chlist`, `guide`, `menu`) has `show/hide/visible/onKey`; `main.js` routes keys and
  overlays call `actions.*` so modules have no cycles. `chlist.js` virtualizes rows; `guide.js` adds a filter/day
  toolbar, a details window (`programme.js`, shared with the banner) and resizes `<video>` for picture-in-picture (`body.guide-open`); `menu.js` holds the audio and stream-info
  submenus. Stream info stays open until BACK, 5 min without a key or the app going to the background, and asks
  `/measure` or `/hlsmeasure` (`player.measure()`) on opening and then every 1 s on multicast (5 s on HLS) for the size, scan and
  frame rate ("1920×1080i50"), on multicast the video bitrate, and the playing track's audio frames
  (`measure-text.js` names them).

## Relay (`src/service`)

The app keeps a Luna subscription to `<appId>.relay/start` open, which starts the HTTP server and keeps the service
alive. Pure helpers (PMT parsing, CRC-32, audio filter, stream buffer, video and audio headers) are in
`relay-core.js`.

| Endpoint | Returns |
|---|---|
| `/udp/<group>:<port>` | The multicast stream, starting with a burst of the last 6 s |
| `/udp/<group>:<port>?track=<n>` | The same with only audio track n (PMT rewritten; `502` if missing) |
| `/hls?track=<n>&url=<playlist>` | An HLS channel as one endless MPEG-TS stream with only track n |
| `/info/<group>:<port>` | Video codec and audio tracks from the channel's feed, as JSON; a channel that isn't playing is joined for it and left after 10 s (at once while another plays) |
| `/hlsinfo?url=<playlist>` | The same from a 64 KB `Range` probe of the newest HLS segment (`source: 'hls'`, no PIDs); never joins multicast |
| `/measure/<group>:<port>` | What a playing channel's stream carries: `video` (`{ codec, width, height, scan, fps }` from the sequence header / SPS) `audio` (`{ format, layout, kbps, hz }` per track, PMT order) and `videoKbps` (video bitrate since the previous request, `null` on the first); never joins |
| `/hlsmeasure?url=<playlist>` | The same from the newest HLS segment (`Range`, until every stream has been read, ≤ 2 MB), without `videoKbps` |
| `/stats` | Counters, joined channels (with the UDP receive buffer `rcvbuf`, `rejoins`, whether the PMT has arrived (`pmt`) and the age of the last video or audio packet in ms (`avAgoMs`, `null` before the first)) and the last 30 requests |

## Build

`scripts/build.mjs` bundles `main.js` with esbuild into one IIFE (webOS loads apps from `file://`, where ES modules
are unreliable), copies the static files and writes `appinfo.json` and the service manifests from `package.json`.
`ares-package` turns `build/` into the `.ipk`, and `scripts/manifest.mjs` writes its Homebrew Channel manifest.
