# Roadmap

## Status

Tested on an LG G5 (OLED65G59LS, firmware 43.21.77, webOS 26, Developer Mode and rooted) and an LG G6 (OLED65G67LW,
firmware 43.21.79, webOS 26); a user reported an LG C2 (OLED65C27LA, 2022, firmware 43.22.27, webOS 26 via Re:New)
working. Start times are `runningMs` (until playback moves; first frame arrives ~0.6 s on HLS).

| Area | State |
|---|---|
| 102 HLS channels, all codec mixes | ✅ Start in ~1.3 – 1.8 s (first frame ~0.6 s) |
| 140 multicast channels via the on-TV relay | ✅ Start in ~2 – 3.5 s (ARD/ZDF up to ~6.5 s); reload and audio switch ~1.1 s |
| Audio switch on HLS channels (`/hls`) | ✅ ~1.4 – 1.6 s HD, ~2 – 2.6 s Full HD, in sync |
| Full HD SRG channels | ✅ 1080p HEVC, start in ~1.5 – 1.8 s |
| Guide, banner, channel list, options menu, stream info, favourites, details | ✅ |
| **Prefer multicast** toggle (HLS ↔ multicast, kept across restarts) | ⚠️ Plays on the G5 with it on (13 Dec); switching both ways not yet checked |
| Stream info size with scan ("1920×1080i50") and **Measured** audio row | ⚠️ Unit tests and the relay on live streams, not yet on a TV |
| Banner badges as a tier list (S violet `FHD`/`HEVC`, A green `HD`/`H.264`, B gray `SD`/`MPEG-2`), no audio badge | ⚠️ Unit tests only, not yet checked on a TV |
| Audio fallback to track 0, segment retry, 15 s API timeout | ⚠️ Unit tests only, not provoked on a TV |
| Guide reload every 3 h | ⚠️ Unit tests only, not watched over days |
| Older webOS versions / other models | ❓ Untested (LG C2 from 2022 on webOS 26 reported working) |

## Open tests on a TV

- [ ] **Slow return to a multicast channel** ([finding](DECISIONS.md#multicast-rejoin)): find the cause by
      repeating the socket test on another device and another network. The app keeps its behaviour either way.
- [ ] **Packet loss over hours:** read `RcvbufErrors` in `/proc/net/snmp` before and after an evening of Full HD
      multicast ([receive buffer](DECISIONS.md#udp-rcvbuf)).
- [ ] Verify audio content by ear on **13 arte D** → ▶ → Audio → "Français" (French and in sync).
- [ ] Zap for longer and watch for the black-screen spinner (seen once before `attach(null)`, not reproduced). If it
      recurs, capture `App.startLog` and `/stats`.
- [ ] Provoke a network retry (unplug network ~10 s): player stays empty for the retry delay, then recovers.
- [ ] Guide follows schedule changes over a day.
- [ ] **Prefer multicast:** toggle both ways on an HLS channel with a non-default track (track kept, labels from the
      new transport); in HLS mode `/stats` shows no feed for the channel; the setting survives an app restart.
- [ ] Provoke audio fallback to track 0 and segment retry.
- [ ] **Status messages:** a frozen HLS stream backs off and shows "HLS stream keeps failing — try Prefer multicast",
      which stays over the frozen first frame and goes once the picture moves;
      the longer IGMP hint fits on one line (and wraps with the guide open); Stream info shows a Retries row only after
      a retry.
- [ ] **Measured values:** Stream info shows "measuring…", then e.g. "1920×1080i50 · H.264" and "AC-3 stereo ·
      48 kHz · 384 kbit/s" for the playing track on HLS and multicast, also after an audio switch; the rows fit;
      playback doesn't stutter while it measures.

## Ideas

### Daily use & UX

- [ ] **Prime-time (`20:15`) jump** in the programme guide toolbar alongside `Now` and `+1 day`.
- [ ] **Custom favourite order** in the `★` tab rather than M3U numbering.
- [ ] **Channel search / A–Z jump** across 242 channels.
- [ ] **UI languages (DE / FR / IT)** and hidden channel groups.
- [ ] **Map ♡** to favourite on remotes where the key reaches the app.

### Playback & features

- [ ] **Subtitles** (multicast only): check whether webOS exposes DVB subtitles or teletext natively
      (`video.textTracks`) before considering relay decoding.
- [ ] **Tell duplicate languages apart on HLS:** number same-name tracks ("Deutsch 2"), as HLS
      [drops the audio-description mark](API.md#hls-pmt).
- [ ] **"5.1" label from the audio frames:** the PMT is missing or wrong on 44 of 150 tracks
      ([findings](DECISIONS.md#pmt-labels)); later, or never.
- [ ] **Replay** for accounts with a replay entitlement ([API notes](API.md#replay)); needs a tester with Replay.
- [ ] **Quick zapping back and forth on multicast:** keep only the previous channel joined for 30 s, so returning takes
      ~1 s (estimate) instead of [up to ~9 s](DECISIONS.md#multicast-rejoin). Costs up to ~27 Mbit/s and some CPU.

### Maintenance & distribution

- [ ] **Relay clean-ups:** follow HLS playlists by `#EXT-X-MEDIA-SEQUENCE` and cap concurrent relay clients.
- [ ] **Batch the `/udp` writes, only if needed:** if playback stutters or `RcvbufErrors` rises. Cuts relay CPU by a
      third ([measured](DECISIONS.md#relay-cpu)). Batch after the audio filter and flush when a stream ends.
- [ ] **Mock mode** with recorded API responses for CI.
- [ ] **Distribution:** the app's own Homebrew Channel repository works on the G5. Next: publish to the default
      repository, track bigger items as GitHub issues, and tell Init7 about the app and what their HLS remux drops.
