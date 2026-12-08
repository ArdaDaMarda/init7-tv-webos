# Architecture

```
                    ┌────────────────────────── LG TV (webOS) ──────────────────────────┐
 api.tv.init7.net ──┤ web app (src/app, bundled)                                        │
  channels, EPG,    │   ├─ HLS channel, default audio ─► <video> (native media pipeline)│
  HLS playlists     │   ├─ multicast channel ─► http://127.0.0.1:8077/udp/<group>:<port>│
                    │   ├─ other audio track ─► …/hls?track=<n>&url=<playlist>  (HLS)   │
                    │   │                        …/udp/<group>:<port>?track=<n>         │
                    │   └─ PMT info ──────────► …/info/<group>:<port>[?hls=<url>]       │
                    │                                   │                               │
 api.init7.net ─────┤                     relay service (src/service, Node.js)          │
  tvchannels.m3u    │                joins the multicast group, serves/filters MPEG-TS; │
                    │                fetches HLS segments for a single audio track      │
                    └───────────────────────────────────┬───────────────────────────────┘
                                                        │ IGMP join / UDP multicast
                                                  Init7 multicast 233.50.230.x:5000
```

The reasons behind each part are in [Decisions & findings](DECISIONS.md).

## App (`src/app/js`)

- **Startup** (`main.js`): plays the cached lineup's last channel at once; the access check, lineup reload and
  guide load run side by side.
- **Lineup** (`channels.js`): the M3U gives all 242 channels in order; the channel API adds HLS URLs for 102 and the
  SRG Full HD lists upgrade 7 channels. They are joined by multicast address, which is the channel id everywhere. Text
  and JSON fetches retry twice, and transient failures preserve previously cached FHD streams and the 242-channel M3U
  lineup.
- **EPG** (`epg.js`): all channels in 6-hour blocks, loaded around "now" and wherever the guide scrolls, reloaded
  after 3 h.
- **Playback** (`player.js`, `player-state.js`): `player-state.js` holds the pure state (a session per channel, an
  attempt per attached stream), URL selector and failure escalation rule; `player.js` wires `<video>` events and timers. HLS goes straight to `<video>`, multicast
  through the relay with `bufferingMinTime: 0`. A watchdog reloads stalled streams with backoff; if HLS stalls
  (~6 – 9 s) or errors twice, it falls back to multicast for 30 min (cleared on manual reload or if multicast fails to
  start). On multicast-only channels with 0 UDP packets after 6 s, the app shows an IGMP router hint under the spinner.
  `App.startLog` records the timing of every start.
- **Audio** (`player.js`, `tracks.js`): another track always reloads through the relay by track index (`/hls?track=<n>`
  or `/udp/<group>:<port>?track=<n>`). After two failed starts the player falls back to the default track. `/info` feeds
  display metadata (video codec, broadcaster labels, audio-description skip), cached 30 min (5 min for HLS fallback).
- **UI:** each overlay (`banner`, `chlist`, `guide`, `menu`) has `show/hide/visible/onKey`; `main.js` routes keys and
  overlays call `actions.*` so modules have no cycles. `chlist.js` virtualizes rows; `guide.js` adds a filter/day
  toolbar and resizes `<video>` for picture-in-picture (`body.guide-open`); `menu.js` holds the audio and stream-info
  submenus.

## Relay (`src/service`)

The app keeps a Luna subscription to `<appId>.relay/start` open, which starts the HTTP server and keeps the service
alive. Pure helpers (PMT parsing, CRC-32, audio filter, stream buffer) are in `relay-core.js`.

| Endpoint | Returns |
|---|---|
| `/udp/<group>:<port>` | The multicast stream, starting with a burst of the last 6 s |
| `/udp/<group>:<port>?track=<n>` | The same with only audio track n (PMT rewritten; `502` if missing) |
| `/hls?track=<n>&url=<playlist>` | An HLS channel as one endless MPEG-TS stream with only track n |
| `/info/<group>:<port>[?hls=<url>]` | Video codec and audio tracks from the running feed's cached PMT, else a brief multicast join (falling back to a 64 KB HLS `Range` probe), as JSON |
| `/stats` | Counters, joined channels and the last 30 requests |

## Build

`scripts/build.mjs` bundles `main.js` with esbuild into one IIFE (webOS loads apps from `file://`, where ES modules
are unreliable), copies the static files and writes `appinfo.json` and the service manifests from `package.json`.
`ares-package` turns `build/` into the `.ipk`.
