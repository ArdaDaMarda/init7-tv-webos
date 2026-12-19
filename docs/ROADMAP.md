# Roadmap

## Ideas

### Daily use & UX

- [ ] **Prime-time (`20:15`) jump** in the programme guide toolbar alongside `Now` and `+1 day`.
- [ ] **Custom favourite order** in the `★` tab rather than M3U numbering.
- [ ] **Channel search / A–Z jump** across 242 channels.
- [ ] **UI languages (DE / FR / IT)** and hidden channel groups.
- [ ] **Map ♡** to favourite on remotes where the key reaches the app.

### Playback & features

- [ ] **Teletext subtitles** (multicast only): the TV's player shows them in sync
      ([tested](DECISIONS.md#subtitles)); needs the relay's `/info` to report teletext subtitle pages and a ▶ menu row.
      DVB subtitles show ~25 – 31 s late in the same player, so they stay off until that is solved.
- [ ] **Tell duplicate languages apart on HLS:** number same-name tracks ("Deutsch 2"), as HLS
      [drops the audio-description mark](API.md#hls-pmt).
- [ ] **"5.1" label from the audio frames:** the PMT is missing or wrong on 44 of 150 tracks
      ([findings](DECISIONS.md#pmt-labels)); later, or never.
- [ ] **Replay** for accounts with a replay entitlement ([API notes](API.md#replay)); needs a tester with Replay.
- [ ] **Quick zapping back and forth on multicast:** keep only the previous channel joined for 30 s, so returning takes
      ~1 s (estimate) instead of [up to ~9 s](DECISIONS.md#multicast-rejoin). Costs up to ~27 Mbit/s and some CPU.
- [ ] **Faster audio switch on Full HD HLS channels:** the relay downloads the whole first segment (19 MB, ~0.8 s of the
      ~2 – 2.6 s on the G5's Wi-Fi) before it sends anything. Passing it on as it arrives saves at most that, but a
      segment that fails halfway could no longer be fetched again.

### Maintenance & distribution

- [ ] **Batch the `/udp` writes, only if needed:** if playback stutters or `RcvbufErrors` rises. Cuts relay CPU by a
      third ([measured](DECISIONS.md#relay-cpu)). Batch after the audio filter and flush when a stream ends.
- [ ] **Mock mode** with recorded API responses for CI.
- [ ] **Distribution:** the app's own Homebrew Channel repository works on the G5. Next: publish to the default
      repository, track bigger items as GitHub issues, and tell Init7 about the app and what their HLS remux drops.
