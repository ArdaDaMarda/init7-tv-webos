# Roadmap

## Status

Tested on an LG G5 (webOS 25), in Developer Mode and rooted.

| Area | State |
|---|---|
| 102 HLS channels, all codec mixes | ✅ Start in ~0.6 s |
| 140 multicast channels via the on-TV relay | ✅ Start in ~2 – 3.5 s (ARD/ZDF up to ~6.5 s); reload and audio switch ~1.1 s |
| Audio switch on HLS channels (`/hls`) | ✅ ~1.3 s, Full HD ~1.9 s, in sync |
| Full HD SRG channels | ✅ 1080p, start in ~0.7 s |
| Guide, banner, channel list, options menu, stream info, settings, favourites, details | ✅ |
| Audio fallback to the default track, segment retry, 15 s API timeout | ⚠️ Unit tests only, not provoked on a TV |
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
- [ ] Provoke the audio fallback and the segment retry.

## Ideas

- [ ] **Seamless audio switch (PID remapping):** keep the relay connection open and forward the new track's
      packets under the same PID. No reload, expected < 0.5 s; same codec only. LG's own switch was seamless on a
      relay stream, so the decoder should cope.
- [ ] **Fast channel change:** join the neighbours (▲/▼) and the previous channel in advance. Costs each channel's
      bitrate (~11 Mbit/s in HD) the whole time. Decided against for now.
- [ ] **Warm up `/hls` when the options menu opens:** would save ~0.3 s (HD) / ~0.8 s (Full HD) per HLS audio
      switch, at the cost of ~2 segments (10 – 40 MB) downloaded per menu open.
- [ ] **Faster later HLS audio switches** (~0.6 s instead of ~1.3 s): join the multicast stream after the first
      switch.
- [ ] **Start a remembered language straight through `/hls`** by remembering each channel's track list, instead of
      starting with the default track and reloading. Decided against for now: the first picture would
      come later and run 12 – 18 s behind live.
- [ ] **Subtitles:** the multicast streams carry DVB teletext; check whether the player exposes it, or decode it in
      the relay.
- [x] Channel list: render only the visible rows (matters on older TVs).
- [ ] Clean-ups: follow the HLS playlist by media sequence number.
- [ ] Relay hardening: limit clients; debug features (`keyLog`, `/stats`) behind a flag.
- [ ] Mock mode with recorded API responses for CI (`Stream info` panel in `▶` is implemented).
- [ ] UI languages DE / FR / IT and hidden channel groups (preferred audio language and DE / FR / IT channel order are
      in `▶ → Settings`).
- [ ] Map ♡ to favourite on remotes where it reaches the app.
- [ ] Replay, for accounts with a replay entitlement ([API notes](API.md#replay)).
- [ ] Publish to the Homebrew Channel repository; turn this roadmap into GitHub issues; let Init7 know.
