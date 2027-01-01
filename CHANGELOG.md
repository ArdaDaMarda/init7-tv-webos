# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.7.3] - 2027-01-01

### Fixed

- The programme guide no longer asks Init7's server for the same hours over and over (about 4 requests a second) while it
  can't be reached. It waits at least 5 s and tries again about every 30 s while open.
- The last line of a description at the top of the programme guide is no longer cut off at the bottom.

## [1.7.2] - 2026-12-30

### Added

- The programme guide goes 6 days back, with a **−1 day** button. OK on a programme that has ended opens its full
  details.

### Fixed

- In the programme guide, ◀ ▶ no longer leap to a day opened earlier when the hours in between aren't loaded yet.
- The programme guide says "Loading programme guide…" right after a jump to another day, not "No programme information".

## [1.7.1] - 2026-12-28

### Changed

- The programme guide goes 6 days ahead instead of 3.
- BACK on live TV opens the TV's own exit prompt, as in other apps, instead of asking for a second press.

## [1.7.0] - 2026-12-23

### Added

- **20:15** in the programme guide's toolbar: jumps to the evening of the day shown, or to the next one if it has begun.
  Pressing it again steps through the evenings.
- The programme guide marks favourites: a gold channel number with a ★ below it, and a ★ in the title.
- In the programme guide, OK on a programme that starts later opens its details with the full description, instead of only
  saying when it starts.
- The audio track you choose is remembered for that channel, also after closing the app: the next visit starts directly
  on it. Choosing the default track clears it. Over HLS such a channel plays ~12 – 18 s behind live from the start, as
  after switching by hand.

### Changed

- Programme details show the whole description instead of its first four lines, and stay open for 2 min instead of 15 s.
- In the programme guide, BACK jumps from any channel straight to the toolbar, on 20:15, and closes the guide from there;
  ▼ returns to the same channel. It no longer returns to Now first; **Now** is next to 20:15.
- Channels whose first track is audio description (`NAR`, e.g. Channel 4) now start on it like any other default track,
  instead of loading a second time to skip it. Choose the main track once and it is remembered.
- The hint to check the router's IGMP settings comes after 11 s instead of 6 s once multicast has played since the app
  started: returning to a channel can take up to ~9 s although IGMP works.
- The channel list closes after 1 min without a key, the programme guide after 5 min. They used to stay on the screen until
  closed by hand.
- In the ▶ menu, ▶ only opens the rows with a ›. It no longer works like OK on the others, where one press too many could
  reload the stream or switch **Prefer multicast**.
- Clicking the small picture closes the programme guide, as it does the channel list and the ▶ menu.
- Choosing the channel you are already watching, in the channel list, in the guide or by number, shows its banner without
  interrupting it. A channel that is stuck or reconnecting still starts anew, and so does ▶ → Reload stream.
- Weekdays in the programme guide are in English like the rest of the app ("Tue 22.12.").

### Fixed

- Leaving the app while the relay was still starting, right after fast zapping or while a channel number was pending
  could start a stream in the background. The channel now plays when you come back.
- The channel list and the programme guide stayed open when the app went to the background: coming back showed the banner
  behind the list, or a guide from hours ago.
- A key pressed right after fast zapping now applies to the new channel at once. Before, the banner could turn up
  behind the channel list, and a digit could get lost.
- Hints: no "OK Watch" on programmes that have ended, "BACK Close" in Programme details, and **+1 day** says when the guide
  ends, as 20:15 does.

## [1.6.0] - 2026-12-19

### Added

- Stream info shows the video bitrate on multicast, updated every second ("1280×720p50 · H.264 · 5.9 Mbit/s"). The
  page now refreshes every 1 s on multicast; on HLS it stays at 5 s.
- A multicast channel that is off air, sending its tables but no picture or sound (seen on Deluxe Rap), now says
  "Channel not sending picture or sound — trying again" after 6 s instead of "Reconnecting… (attempt n)". Retries stay
  as they were. The relay's `/stats` reports per channel whether its PMT has arrived (`pmt`) and how long
  ago its last video or audio packet did (`avAgoMs`).

### Changed

- Stream info stays open for 5 min after the last key instead of 15 s, so its measured values can be watched.
- Stream info's heading shows the channel number like the ▶ menu: "Stream info · 1 · SRF 1".
- The ▶ menu and its Audio track list are only as wide as their longest row (440 – 620 px and 440 – 760 px) instead
  of always 620 px and 760 px. Stream info is 680 px instead of 720 px, fixed because its values change every second.
- The ▶ menu's Audio row leaves out the track's purpose, so it fits: "Audio: Deutsch (3/3)" instead of "Audio:
  Deutsch · Audio description (3/…". The Audio track list still names it.
- Long names in the Audio track list end in "…" and keep the codec visible.
- Clock, times and channel numbers use fixed-width digits, so they no longer shift sideways when a digit changes.

### Removed

- "Subtitles" in Programme details: the app can't show subtitles, so the note only raised expectations.

### Fixed

- After the lineup reloaded (at start and every 6 h), the playing channel kept its old number, name and logo in the
  banner and the ▶ menu until the next channel change, e.g. when Init7 added a channel before it.
- The relay no longer reads a table from a TS packet without payload, and no longer copies a PMT's CRC into the
  rewritten PMT when a stream's descriptor length runs past the section. Both only happen with broken streams.
- Spacing between icons, labels and hints on webOS 5 and 6 (2020 and 2021 TVs): it used flexbox `gap`, which their
  browser engine ignores. Margins now space them, unchanged on newer TVs.

## [1.5.1] - 2026-12-13

### Added

- Homebrew Channel repository: add `https://ardadamarda.github.io/init7-tv-webos/apps.json` in Homebrew Channel to
  install and update the app on the TV. Releases now include `webosbrew.manifest.json`.

### Fixed

- Multicast channels that stalled for good after a few minutes, with every retry replaying the same seconds: when the
  network stops sending a playing channel, the relay now joins it again
  ([finding](docs/DECISIONS.md#lost-membership)). The picture still pauses for several seconds.
- When the relay service reports a failure, the app retries after 1 s instead of waiting 8 s first. A relay that isn't
  available no longer makes the app drop the chosen audio track.
- Multicast with a chosen audio track waits 6 s instead of 4 s for the stream, so a channel that comes back slowly
  keeps the track.
- HLS with a chosen audio track: an outdated playlist can no longer make the picture jump back to an old segment.

### Changed

- Starting the app in the first hour of a 6-hour guide block no longer downloads the previous block (~3 MB).

## [1.5.0] - 2026-12-13

### Added

- **Prefer multicast** in the ▶ menu (TV only, kept across restarts): every channel plays multicast through the relay.
  Off (default) plays HLS where the channel has it. Changing it reloads the current channel and keeps the audio track.
- `/hlsinfo?url=<playlist>`: track and codec info from a 64 KB `Range` probe of the newest HLS segment.
- Stream info (TV only) shows what the stream itself carries, refreshed every 5 s while the page is open: the coded
  size with scan and frame rate in the Video row ("1920×1080i50 · H.264", "960×1080i50") and the playing track's
  audio frames in a **Measured** row ("AC-3 stereo · 48 kHz · 384 kbit/s"). Labels, the audio menu and the banner
  stay with the PMT.
- `/measure/<group>:<port>` and `/hlsmeasure?url=<playlist>`: the video's sequence header / SPS and each track's audio
  frame header, read from a playing multicast feed (never joins; each stream at most every 4 s, video again only at a
  keyframe) or from the newest HLS segment.
- Compatibility: an LG C2 (OLED65C27LA, 2022, webOS 26) reported working.
- Banner badges as a tier list, resolution and codec on one scale: violet `FHD` and `HEVC`, green `HD` and `H.264`,
  gray `SD` and `MPEG-2` (new; MPEG-2 had no badge).
- `tools/ts-info.py`: audio and video info of one, several or all channels from multicast, with the same parsing
  rules as the relay, plus what the frames carry (layout, bitrate, scan, frame rate), teletext/DVB subtitles, HbbTV
  and SCTE-35; `--compare` decodes the tracks to tell whether two of them carry the same audio.

### Changed

- HLS and multicast are fully separate: track labels come from the transport that plays (`/info` for multicast,
  `/hlsinfo` for HLS), so HLS mode never joins multicast. On HLS, audio description and clean audio are no longer
  marked and "5.1" isn't shown: Init7's HLS PMT drops those descriptors and gives audio-description tracks a plain
  language (SRF 1's `nar` becomes `deu`). Documented in [API notes](docs/API.md#hls-pmt).
- After switching **Prefer multicast**, nothing shown (track names, marks, codec, retry count) carries over from the
  other transport; with a non-default audio track the track list comes from the new transport's PMT.
- The PMT parser reports only what is sent: no purpose from `NAR`/`qad` codes (the label still reads "Audio
  description" from the code), no "clean audio" for the user-defined classification `0x17`, and AC-3
  `component_type` `0x00` is read as mono instead of unknown. No label changes on today's channels.
- The stall watchdog waits 12 s on every stream (HLS used 6 – 9 s).
- Each multicast feed asks for a 2 MB UDP receive buffer (~1 MB granted on the G5, was 212 KB): the default
  overflowed and lost datagrams, see [decisions](docs/DECISIONS.md#udp-rcvbuf).
- The audio filter passes kept packets as runs of the input instead of copying each one; unchanged datagrams are not
  copied at all.
- `npm run deploy` on a rooted TV no longer leaves a `luna-send` installer process running on the TV.
- A stream counts as recovered only after 10 s of playback, not at its first frame, so a stream that freezes right
  after starting now backs off (1, 2, 4 … 15 s) and shows its attempt count instead of reloading every 13 s silently.
- Status messages name the cause: "HLS stream keeps failing — try Prefer multicast" (from the 2nd retry, TV only),
  the IGMP hint adds "or turn off Prefer multicast" on channels that also have HLS, and a relay service that didn't
  start says so. A message stays until the picture moves, also over the frozen first frame of a stalled stream.
- The audio fallback toast names the tracks ("English not available on this stream, playing Deutsch").
- Stream info shows the retries on the current channel and the reason and time of the last one, once there was one.

### Removed

- The audio-track badge on the banner (e.g. "English", "Deutsch · Audio description"); the ▶ menu shows the track.
- The automatic HLS → multicast fallback (30 min) and its toast. A broken HLS stream keeps retrying HLS; switch
  **Prefer multicast** on instead.
- `/info?hls=<url>`: `/info` no longer falls back to the HLS probe.

## [1.4.2] - 2026-12-08

### Changed

- Multicast audio switching selects the track by PMT index (`/udp/<group>:<port>?track=<n>`, like `/hls?track=<n>`)
  instead of by PID, so it no longer depends on the app knowing the PIDs; LG's `selectTrack` fallback is gone. A missing
  track returns `502`, and after two failed starts the player falls back to the default track.
- Playback state is split into pure, unit-tested rules (`player-state.js`): one session per channel and one attempt per
  attached stream. A failure during a tentative HLS → multicast fallback now returns to HLS and keeps the chosen track.
- `/info` on a channel that was just joined waits for that channel's PMT instead of joining the multicast group a
  second time.

## [1.4.1] - 2026-12-07

### Added

- Multicast "no packets" hint: when a multicast-only channel receives 0 UDP packets after 6 s, the app shows
  *"No multicast stream received — check router IGMP settings"* under the spinner instead of spinning silently.
- HLS `Range` fallback for `/info`: if multicast is unreachable (e.g. Wi-Fi or router without IGMP Proxy), the relay
  reads the PAT/PMT from the first 64 KB of the newest HLS segment (`HTTP 206`) so `HEVC` and audio codecs still appear
  (cached 5 min so full multicast labels take over once IGMP works).

### Fixed

- Transient network blips (such as a router applying settings) no longer downgrade SRG Full HD channels to 720p or
  overwrite the 242-channel M3U lineup with the 102-channel API fallback: `getText()` now retries twice like `getJson()`,
  and missing FHD lists preserve previously cached FHD streams.
- Long reconnect/status messages under the spinner now wrap neatly inside the 576 px picture-in-picture window when
  the programme guide is open.

## [1.4.0] - 2026-12-06

### Added

- Programme guide toolbar with filter tabs (`All / ★ / DE / FR / IT / EN / World`), `Now` and `+1 day`, reachable by
  pressing ▲ from the top row or with the pointer. Opening the guide from favourites starts on ★.
- Previous channel recall via `0` (multi-digit numbers like `10` still work) or `▶ → Previous`.
- Live resolution (`FHD` / `HD` / `SD`, from the decoded stream), `HEVC`, non-default audio, and `★ List` (when zapping
  in favourites mode) badges on the banner, plus a monogram fallback when a channel logo is missing or fails to load.
- Automatic **HLS → Multicast fallback**: if an HLS stream stalls (~6 – 9 s) or fails twice (e.g. Init7's occasional
  HLS PTS wraparound glitch), the app shows a status message and switches that channel to multicast via the relay for
  30 min (`Multicast (HLS fallback)` in `Stream info`), reverting cleanly to HLS if multicast is unavailable or when
  using `Reload stream`.
- `Reconnecting…` status below the spinner after two consecutive stream retries.
- `Stream info` (delivery, video resolution & codec, audio track & codec, last start time, stream address, app version)
  in the options menu (`▶`).
- Position indicator (`2 / 92`) and remembered filter tab in the channel list.

### Changed

- Channel list now renders only the visible rows plus a small buffer instead of all 242 channels at once.
- In the programme guide, `BACK` returns to Now before closing, and pressing OK on an ended show reports when it ended.
- Channels always start on the broadcaster's default audio track (no cross-channel language memory, avoiding surprise
  relay reloads and ~15 s live delay), while still skipping a track-0 audio description track (`NAR`, e.g. Channel 4)
  in favour of the main track.
- Replaced the app icon with a custom high-contrast TV7 launcher icon.

### Fixed

- Audio track descriptor parsing: DVB supplementary-audio language (`0x7f`) now wins over `0x0a` regardless of
  descriptor order (fixes ARD/arte tracks showing `mis`/`qks`/`mul` instead of `deu`), AC-3 `component_type = 0x00`
  is no longer misread as mono, PAT/PMT sections validate CRC-32 and descriptor bounds, `NAR`/`qad` tracks infer
  audio description cleanly, `sameLang` no longer false-matches unrelated 3-letter codes, and failed `/info` lookups
  are cached briefly to avoid repeated 4 s timeouts when multicast is unreachable.
- UI navigation polish: tuning from a non-`★` guide tab now exits `★ List` mode, `BACK` in options submenus keeps the
  previous focus, clicking the live picture closes open overlays, and remote keys are ignored while the "not authorised"
  screen is shown.
- Startup and relay polish: banner and guide show "Loading programme guide…" during initial EPG fetch; `online` events
  retry immediately after network loss; `Stream info` updates live as resolution and start time arrive; the relay's HLS
  segment cache is capped at 64 MB and uses WHATWG `URL` instead of legacy `url.parse()`.

## [1.3.0] - 2026-12-03

### Added

- `App.startLog` in the web inspector: the timing of the last 30 stream starts (attached, first frame, running).

### Changed

- Multicast channels start about 3.5 s sooner: ~2 – 3.5 s instead of ~5.5 – 6 s on most channels (ARD/ZDF channels
  up to ~6.5 s). Relay streams tell the TV's player to skip its ~4 s pre-roll (webOS `mediaOption`
  `bufferingMinTime: 0`).
- A stream that fails or stalls is retried with an emptied player: the TV's player is reset for the retry delay
  instead of only getting the stream again.
- Faster, lighter relay delivery: `/info` scans incoming PMTs incrementally and aborts immediately if the client
  disconnects; the 6 s multicast burst is flushed in 256 KB batches instead of a single large allocation; if port 8077
  is busy, the relay falls back to another localhost port.
- Smoother startup and background behaviour: the current 6-hour EPG block loads before prefetching the adjacent block;
  30 s housekeeping pauses while the app is hidden and refreshes immediately on resume (including the open guide).
- "Not authorised" now retries automatically every 60 s, on resume, or immediately when pressing OK, instead of
  requiring an app restart.
- Docs shortened and reorganised around the key findings: the LG player's limits, the relay and its tricks.

### Fixed

- Remembered audio language now matches across 2-letter HLS codes (`en`, `fr`, `de`) and 3-letter DVB multicast codes
  (`eng`, `fra`, `deu`). Selecting an audio description, clean audio or special-code (`mis`, `zxx`, `qaa`–`qtz`) track
  no longer overwrites the preferred language.
- The relay's audio filter now drops pre-PAT/pre-PMT packets, reassembles multi-packet PMTs spanning UDP datagrams with
  contiguous continuity counters, and splits rewritten PMTs larger than 183 bytes across multiple TS packets.
- An empty HLS playlist glitch no longer wipes the relay's seen-segment set or re-sends old segments.
- Reconnecting to a restarted relay service waits for the new port instead of resolving immediately with a stale one,
  and client cleanup uses `res.on('close')`.
- The stall watchdog resets `lastTime` on every stream attach so slow starts always get the full retry window.
- Input and overlay edge cases: `BACK` (or opening an overlay) cancels channel-number entry without arming exit;
  closing the channel list cancels a pending hold-OK favourite toggle; resuming after an auth failure no longer shows a
  stale channel banner; lineup refreshes also detect Full HD multicast stream changes.

## [1.2.0] - 2026-11-14

### Added

- Full HD (1080p) for SRF 1, SRF zwei, SRF info, RTS 1, RTS 2, RSI LA 1 and RSI LA 2: the app plays Init7's Full HD
  versions of these channels instead of the 720p ones. Number, name, guide and favourites stay the same.
- "Reload stream" in the options menu (▶), for a stream that hangs. The chosen audio track is kept.

### Changed

- Reloading a multicast channel and switching its audio track take ~0.5 s instead of ~5 s. The relay keeps the
  last 6 s of the current channel and sends them to a new connection at once; the TV's player waits for about 5 s
  of video before it starts. Only the current channel is kept, for 10 s after it was last played. Starting a channel
  still takes ~5 s.
- Switching the audio track on an HLS channel takes ~1.5 – 2 s every time (~2 – 3 s on the Full HD channels). Before,
  the first switch on a channel took ~5 s and the later ones ~0.6 s. The relay now fetches Init7's HLS segments itself, keeps only the chosen track and passes them to the
  player, instead of joining the channel's multicast stream. After a switch, playback runs ~12 – 18 s behind live.
- The audio track list of the running multicast channel is read from the relay's buffer instead of joining the
  channel a second time.
- The relay accepts only multicast group addresses (224.0.0.0 – 239.255.255.255).
- The relay's `/stats` lists the last 30 requests with the player's headers, the time to the first byte and the
  bytes sent after 0.5 – 5 s, to find out where a slow start loses its time.
- Docs: multicast channels take ~5 s to start, not ~1.4 s as stated before (HLS is ~0.6 s as stated).
- `npm run dev` works on a rooted TV: if `ares-install` fails, the package is copied over SSH and installed through
  the TV's installer service.

### Fixed

- An audio track the relay can't deliver no longer leaves the channel retrying for good. After two failed starts
  the channel plays its default track and a note says so; choosing the track again tries it once more.
- A request to Init7's API that never answers is given up after 15 s. Before, it could leave a part of the guide
  without updates until the app was restarted.
- The key hints under the channel list fit on one line again ("BACK Close" had wrapped onto a second line).

## [1.1.0] - 2026-11-13

### Added

- Richer programme details in the guide and in the expanded banner: duration, season and episode, country, age
  rating, a "Subtitles" note, and host, cast, guests and director where the EPG provides them.

### Changed

- Fast zapping: while channel-switch presses keep coming, only the banner follows; the stream starts once they
  pause, so the channels in between are never loaded. A single press still switches at once.
- Faster start: the programme guide, the channel list and the authorization check load side by side.

### Fixed

- The guide no longer goes stale while the app stays open for days: programme data is reloaded every 3 hours and
  picks up changed, added and cancelled programmes.
- The relay drops a client that stops reading the stream (32 MB backlog) instead of buffering without limit. The
  app reconnects by itself. `/stats` counts these as `dropped`.

## [1.0.0] - 2026-10-21

First public version.

### Channels and playback
- All 242 Init7 channels: HLS where Init7 offers it (102, ~0.6 s switching), the 140 multicast-only channels through a
  small relay service that runs on the TV (~1.4 s). No extra device or router changes needed.
- Native webOS playback of the broadcast codecs (MPEG-2/H.264 video, MP2/AC-3 audio) that browser-based IPTV players
  can't decode
- Stall watchdog with automatic reload; playback resumes after leaving and reopening the app

### Programme guide
- EPG for all channels: info banner with now/next and progress, programme details, and a guide grid with live
  picture-in-picture

### Audio
- Audio track list (▶ → Audio) with the broadcaster's descriptions: language, audio description / clean audio, codec
  (MP2, Dolby Digital, 5.1). The relay reads them from the channel's multicast stream, because Init7's HLS drops them.
  Unknown language codes are shown as the code (e.g. "MIS"); no language is guessed.
- Audio switching stays in A/V sync: a non-default track is delivered by the relay as the stream's only audio track,
  because switching tracks inside the webOS player loses sync. A switch takes ~1.5 s.
- The preferred language is remembered across channels; the main mix is preferred over audio description or clean
  audio, and those tracks never become the default language.

### Navigation (LG AI Magic Remote)
- Channel list with logos, what's on now, filters (All / ★ / DE / FR / IT / EN / World), "CH ∧∨" page, hold OK for
  favourites
- Live TV: OK = channel list, ◀ = programme guide (the GUIDE button is caught by webOS 25), ▶ = options menu, wheel
  or ▲▼ = switch channel, 123 keypad for channel numbers (OK on the keypad switches immediately)
- Colour and INFO keys work on remotes that have them; pointer support

### Project
- Build pipeline: esbuild bundle, ESLint, Prettier, unit tests (`npm run check`), `npm run dev` to build and install on
  a TV
- GitHub Actions: CI on every push and pull request, and a release workflow that builds the `.ipk` for version tags
- Diagnostic tools: DevTools driver (`tools/cdp.mjs`), stream/audio analysis (`tools/ts-audio.mjs`,
  `tools/audio-compare.mjs`, `tools/tsprobe.ps1`), diagnostic test app (`tools/probe/`)
