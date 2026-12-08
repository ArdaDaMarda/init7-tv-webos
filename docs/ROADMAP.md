# Roadmap

## Status

Tested on an LG G5 (OLED65G59LS, webOS 26, Developer Mode and rooted) and an LG G6 (OLED65G67LW, webOS 26). Start times
are `runningMs` (until playback moves; first frame arrives ~0.6 s on HLS).

| Area | State |
|---|---|
| 102 HLS channels, all codec mixes | ✅ Start in ~1.3 – 1.8 s (first frame ~0.6 s) |
| 140 multicast channels via the on-TV relay | ✅ Start in ~2 – 3.5 s (ARD/ZDF up to ~6.5 s); reload and audio switch ~1.1 s |
| Audio switch on HLS channels (`/hls`) | ✅ ~1.4 – 1.6 s HD, ~2 – 2.6 s Full HD, in sync |
| Full HD SRG channels | ✅ 1080p HEVC, start in ~1.5 – 1.8 s |
| Guide, banner, channel list, options menu, stream info, favourites, details | ✅ |
| HLS → Multicast fallback, audio fallback to track 0, segment retry, 15 s API timeout | ⚠️ Unit tests only, not provoked on a TV |
| Guide reload every 3 h | ⚠️ Unit tests only, not watched over days |
| Older webOS versions / other models | ❓ Untested |

## Open tests on a TV

- [ ] Verify audio content by ear on **13 arte D** → ▶ → Audio → "Français" (French and in sync).
- [ ] Zap for longer and watch for the black-screen spinner (seen once before `attach(null)`, not reproduced). If it
      recurs, capture `App.startLog` and `/stats`.
- [ ] Provoke a network retry (unplug network ~10 s): player stays empty for the retry delay, then recovers.
- [ ] Guide follows schedule changes over a day.
- [ ] Provoke HLS → Multicast fallback on a broken HLS stream, audio fallback to track 0, and segment retry.

## Ideas

### Daily use & UX

- [ ] **Prime-time (`20:15`) jump** in the programme guide toolbar alongside `Now` and `+1 day`.
- [ ] **Custom favourite order** in the `★` tab rather than M3U numbering.
- [ ] **Channel search / A–Z jump** across 242 channels.
- [ ] **UI languages (DE / FR / IT)** and hidden channel groups.
- [ ] **Map ♡** to favourite on remotes where the key reaches the app.

### Playback & features

- [ ] **Optional "Multicast only" mode** for live-edge DVB even when HLS is healthy.
- [ ] **Subtitles:** check whether webOS exposes DVB subtitles or teletext natively (`video.textTracks`) before
      considering relay decoding.
- [ ] **Replay** for accounts with a replay entitlement ([API notes](API.md#replay)); needs a tester with Replay.

### Maintenance & distribution

- [ ] **Relay clean-ups:** follow HLS playlists by `#EXT-X-MEDIA-SEQUENCE` and cap concurrent relay clients.
- [ ] **Mock mode** with recorded API responses for CI.
- [ ] **Distribution:** publish to the Homebrew Channel repository, track bigger items as GitHub issues, and let Init7
      know.
