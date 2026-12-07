# Roadmap

## Status

Tested on an LG G5 (OLED65G59LS, webOS 26, Developer Mode and rooted) and an LG G6 (OLED65G67LW, webOS 26).

| Area | State |
|---|---|
| 102 HLS channels, all codec mixes | ✅ Start in ~0.6 s |
| 140 multicast channels via the on-TV relay | ✅ Start in ~2 – 3.5 s (ARD/ZDF up to ~6.5 s); reload and audio switch ~1.1 s |
| Audio switch on HLS channels (`/hls`) | ✅ ~1.3 s, Full HD ~1.9 s, in sync |
| Full HD SRG channels | ✅ 1080p, start in ~0.7 s |
| Guide, banner, channel list, options menu, stream info, favourites, details | ✅ |
| HLS → Multicast fallback, audio fallback to track 0, segment retry, 15 s API timeout | ⚠️ Unit tests only, not provoked on a TV |
| Guide reload every 3 h | ⚠️ Unit tests only, not watched over days |
| Older webOS versions / other models | ❓ Untested |

## Open tests on a TV

- [ ] A different language really plays: **13 arte D** → ▶ → Audio → "Français", in sync? (SRF 1 is a poor test:
      its `eng` track often carries German.)
- [x] A multicast channel stays stable and in lip sync for 30+ min without the player's pre-roll, with no
      screensaver and no remote input (ZDFneo, 37 min: no retry or stall, the clock kept pace with real time, relay
      `dropped` 0).
- [x] Fast zapping with the player emptied before each relay stream: 30 changes in 52 s, HLS and multicast mixed.
      No retry or hang; multicast 2.4 – 5.9 s, HLS 1.3 – 1.8 s until the picture moves; relay `dropped` 0.
- [ ] Zap for longer and watch for the black screen with a spinner (seen once without `attach(null)`, not
      reproduced). If it comes back, read `App.startLog` and `/stats` before anything resets them.
- [ ] Provoke a retry (unplug the network ~10 s): the player stays empty for the retry delay, then recovers by itself.
- [ ] Guide follows schedule changes over a day.
- [x] Does any channel's PMT span two UDP datagrams? Fixed: `createAudioFilter` and `createPmtScanner` now reassemble
      multi-packet PMTs across datagrams and split rewritten PMTs > 183 bytes.
- [ ] Provoke the automatic HLS → Multicast fallback on a broken HLS channel (when Init7 hits a PTS wraparound glitch)
      and verify the switching status message and 30-min confirmation toast on the TV.
- [ ] Provoke the audio fallback and the segment retry.

## Ideas

### Daily use & UX

- [ ] **Prime-time (`20:15`) jump** in the programme guide toolbar alongside `Now` and `+1 day`.
- [ ] **Custom favourite order:** move channels up/down in the `★` tab rather than keeping M3U numbering.
- [ ] **Channel search / A–Z jump** for finding a channel across 242 entries without long scrolling.
- [ ] **UI languages (DE / FR / IT)** and hidden channel groups.
- [ ] **Map ♡** to favourite on remotes where the key reaches the app.

### Playback & features

- [x] **Automatic HLS → Multicast fallback:** stalled or failing HLS streams (such as Init7's occasional 33-bit PTS
      wraparound glitches) now switch automatically to multicast via the relay for 30 min, reverting safely if multicast
      is unreachable.
- [ ] **Optional "Multicast only" mode:** for setups that prefer live-edge DVB over ~0.6 s HLS starts even when HLS is
      healthy.
- [ ] **Subtitles:** check whether webOS exposes DVB subtitles or teletext natively (`video.textTracks` / `selectTrack`)
      before considering relay decoding.
- [x] **Multicast "no packets" hint:** when a multicast-only channel receives 0 UDP packets after 6 s, the app shows
      *"No multicast stream received — check router IGMP settings"* under the spinner.
- [ ] **Replay,** for accounts with a replay entitlement ([API notes](API.md#replay)); needs a tester with Replay.

### Maintenance & distribution

- [ ] **Relay clean-ups:** follow HLS playlists by `#EXT-X-MEDIA-SEQUENCE` and cap concurrent relay clients.
- [ ] **Mock mode** with recorded API responses for CI.
- [ ] **Distribution:** publish to the Homebrew Channel repository, track bigger items as GitHub issues, and let Init7
      know.
