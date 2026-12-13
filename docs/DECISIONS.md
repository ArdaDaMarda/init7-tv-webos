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

Track labels come from the PMT of the transport that plays: the multicast PMT (`/info`) or, for HLS delivery, a 64 KB
`Range` probe of the newest HLS segment (`/hlsinfo`). The two are cached apart and never mixed, so HLS mode never joins
multicast. Init7's HLS remux [rewrites the PMT](API.md#hls-pmt): it drops the supplementary audio descriptor, resets
the ISO 639 audio type and takes the language from that descriptor. On HLS an audio-description or clean-audio track
therefore shows as a plain language (SRF 1's `nar` track is "Deutsch"), no "5.1" is shown, and a track-0 audio
description is skipped only where its code survives (Channel 4 `NAR`). Unknown language codes are shown as sent (e.g.
`MIS`), never guessed.

## <a name="parse-as-sent"></a>The parsers report what is sent, nothing guessed

Both transports go through the same PMT parser (`audioStreams` in `relay-core.js`; `tools/ts-info.py` mirrors it):

- **A purpose only from a descriptor:** DVB supplementary audio (editorial classification 1 – 3), the ISO 639 audio
  type (2 hearing impaired → clean audio, 3 → audio description) or the AC-3 service type. A language code never
  sets one; `NAR` stays the language `NAR`, which the UI names "Audio description" (code → text, as for `deu` →
  "Deutsch").
- **Spec precedence, not correction:** the supplementary descriptor's language and classification win over the
  ISO 639 descriptor (EN 300 468), so Das Erste's `mis` track reads "Deutsch · Audio description".
- **Unknown stays unknown:** user-defined classifications (`0x17`–`0x1f`) and unmapped stream types give no purpose or
  codec. AC-3 `component_type` `0x00` is mono as sent, not a placeholder.
- **Shown as parsed everywhere but Stream info:** track names, purposes, "5.1" and the video codec in the audio menu,
  the banner and the track-0 audio-description skip come from these values unchanged. Only Stream info adds what the
  frames carry ([measured audio](#measured-audio)); a measurement never changes a label.
- **Verified on 12 Dec 2026** on every channel: 109 HLS playlists (64 KB probe) and 235 multicast channels, with the
  same track count and order as an independent PMT dump.

## <a name="pmt-labels"></a>PMT track labels describe the channel, not the programme

Measured on multicast on 8 – 9 Dec 2026 with `tools/ts-info.py` (`--compare` decodes the tracks).

- **Language tags are fixed per PID.** SRF 1 tags track 2 `eng` permanently. During a German programme it carried the
  same audio as track 1 (correlation 0.997), so the app correctly shows what is sent ("English") but it is not English
  at that moment. The other SRG channels use the same layout (`eng` on track 2); not decoded.
- **The AC-3 channel layout in the PMT is often missing or wrong.** The app adds "5.1" to a label only if the PMT's
  AC-3/E-AC-3 descriptor (`0x6a`/`0x7a`) says so (`codecLabel` in `tracks.js`); "mono" or "stereo" is never shown. The
  150 AC-3/E-AC-3 tracks on 95 channels, compared with their frame headers (`acmod`, `lfeon`) on 9 Dec:

| PMT vs frames | Tracks | Label in the app |
|---|---|---|
| Match | 106 | Correct |
| No layout in the PMT | 37 | Never "5.1" |
| PMT 5.1, frames 2.0 (SRF info and SRF info FHD tracks 1 – 2, MTV) | 5 | "5.1" on stereo audio |
| PMT stereo, frames 5.1 (Channel 5 track 2) | 1 | "5.1" missing |
| PMT mono, frames 2.0 or 5.1 (Puls 8 track 1) | 1 | "5.1" missing |

Most mismatches are a per-channel declaration while the real layout follows the programme: SRF info declares 5.1 and
was sending stereo. Puls 8 is plainly wrong: its descriptor `f0 40 01 01 01` has `component_type` `0x40` (full service,
complete main, channels `000` = mono) and `bsid` 1, while the frames have `bsid` 6 and were 5.1 on 8 Dec and 2.0 on
9 Dec. ProSieben sends `component_type` `0x00`, which also says mono. Both are read as sent: the parser
corrects nothing (and the app shows only "5.1", so neither label changes).

On HLS there is no layout at all (the AC-3 descriptor is [dropped](API.md#hls-pmt)), so "5.1" appears only on
multicast. Labels stay exactly as sent ([parse as sent](#parse-as-sent)); what the frames really carry is shown
apart, in Stream info ([measured audio](#measured-audio)). Correcting labels from the frames is
[not decided](ROADMAP.md#playback--features).

## <a name="measured-audio"></a>Stream info shows what the stream carries, everything else the PMT

The relay reads the stream's own headers for Stream info: the coded size, scan and frame rate in the **Video** row
("1920×1080i50 · H.264"; a reduced width such as 960×1080 shows as sent) and the playing track's audio frames in the
**Measured** row ("AC-3 stereo · 48 kHz · 384 kbit/s"). Labels, the audio menu and the banner stay with the PMT as
sent; nothing there changes from a measurement.

- **Banner:** only the resolution (measured: `videoHeight`) and the video codec (the PMT stream type, which the
  decoder needs). Both share one tier scale, so the colours read like a tier list: **S** violet `FHD`, `HEVC`;
  **A** green `HD`, `H.264`; **B** gray `SD`, `MPEG-2` (`4K` is never sent and would be S). On 12 Dec: 7 channels
  S S (SRG Full HD), 153 S A, 30 A A, 17 B A, 40 B B. No audio badge: the track's name is in the ▶ menu, and a
  measured layout badge would appear late on every channel change.
- **Why only Stream info:** it is the diagnostic page of the stream that plays, so a mismatch shows next to the sent
  value instead of silently replacing it.
- **Scan as sent:** interlaced means coded for fields: MPEG-2 `progressive_sequence` 0, H.264 `frame_mbs_only_flag` 0,
  HEVC `general_interlaced_source_flag` (HEVC with both or neither source flag: no scan shown). The frame rate comes
  from the MPEG-2 sequence header, the H.264 VUI or the HEVC VPS timing info, only if sent, and is named like
  broadcast does: fields for interlaced (`1920×1080i50` = 25 frames), frames for progressive (`1280×720p50`). Until
  the first answer (and on desktop) the row shows the decoder's size without a scan.
- **Read on demand:** a feed reads the headers only from the first `/measure` request until 12 s after the last (each
  stream at most every 4 s; the page asks every 5 s), from packets it receives anyway, starting from the feed's
  PMT; it never joins a group. After the first read, video is read again only from a PES marked as a keyframe
  (`random_access_indicator`), not from every frame until the next SPS. Four of five channels checked on 12 Dec mark
  exactly their SPS-carrying PES; 233.50.230.5 sends the SPS every second but marks only every ~2.7 s.
  `/hlsmeasure` reads the newest segment with `Range` until every stream has been read (≤ 2 MB; audio frames sit
  80 – 400 KB in, up to ~600 KB in Full HD; segments start with a keyframe, so the SPS comes first) and measures each
  segment once. The page asks on opening and every 5 s; measure requests stay out of the connection log.
- **What frames can't tell:** AC-3 `bsmod` is 0 on every track, also SRF's audio-description tracks, so the frames
  never recover an audio-description mark that HLS drops.
- **Measured 12 Dec 2026**, HLS and multicast give the same headers: SRF 1 720p50, 2.0 on all three tracks
  (multicast PMT 5.1 on track 1); Das Erste, ZDF and Channel 4 1080i50 (Init7 carries Das Erste in 1080i); SRG Full HD
  1080p50 HEVC; RTL, ProSieben and BBC One 576i50 MPEG-2; Puls 8 AC-3 5.1 at 224 kbit/s (PMT mono; 2.0 the same
  morning). `tools/ts-info.py` reads the same.

## <a name="delivery-mode"></a>HLS and multicast are separate: "Prefer multicast"

102 channels have both HLS and multicast, 140 only multicast. Which one plays is the user's choice, and nothing crosses
between the two.

| | Prefer multicast **Off** (default) | Prefer multicast **On** |
|---|---|---|
| 102 channels with HLS | HLS, straight to `<video>`; another audio track via `/hls?track=<n>` | Multicast via `/udp/<group>:<port>` (`?track=<n>`) |
| 140 multicast-only channels | Multicast | Multicast |
| Track labels and codec | From the transport that plays: `/hlsinfo` on HLS, `/info` on multicast | `/info` |

- **Shown only what the playing stream carries:** track names, audio-description / clean-audio marks, "5.1" and the
  video codec come from the transport that plays and are never filled in from the other one. After a switch the old
  values (and the retry count in Stream info) are cleared at once; a single-track stream (non-default track) takes
  its track list from the new transport's PMT. So HLS shows less ([what it lacks](API.md#hls-pmt)); "Audio
  description" still appears there where the language code itself says so (`NAR`, `qad`).
- **The setting:** one row in the ▶ menu, `preferMulticast` in `settings.js` (localStorage, kept across restarts).
  Shown only on the TV; desktop Chrome has no relay and ignores it. Changing it reloads the current channel on the
  other transport and keeps the chosen audio track; its labels are read again from the new transport.
- **Never automatic:** errors and stalls retry on the same transport with backoff (1, 2, 4 … 15 s). The stall watchdog
  reloads after 4 ticks (12 s) on every stream. In HLS mode the TV never joins multicast for an HLS channel, not even
  for track info.
- **Recovered means 10 s of playback** (`STABLE_PLAY_S`), not `playing`: webOS fires `playing` at the first frame, also
  on a stream that freezes right after (the PTS bug below). Resetting there kept such a stream reloading every ~13 s at
  a 1 s delay with no message.
- **Messages point to the remedy, never apply it** (`status-text.js`): from the 2nd HLS retry "HLS stream keeps
  failing — try Prefer multicast"; with 0 multicast packets after 6 s the IGMP hint, plus "or turn off Prefer
  multicast" on channels that also have HLS; "TV relay service not running" when the relay didn't start. The message
  stays until the playback clock moves, not just to the first frame, so it remains readable on a stream that freezes
  right after it.
- **The audio fallback stays:** a single-track stream that fails to start twice plays the default track on the same
  transport ("English not available on this stream, playing Deutsch").

What each mode gives:

| | HLS | Multicast |
|---|---|---|
| Start (`runningMs`) | ~1.3 – 1.8 s | median 3.5 s (1.6 – 6.6 s) |
| Audio switch | ~1.4 – 1.6 s (FHD ~2 – 2.6 s), then ~12 – 18 s behind live | ~1.1 s, at live |
| Init7's 33-bit PTS bug (A/V `start_time` off by ~95,360 s ≈ `2^33 / 90000`; picture freezes or loops) | Affected: keeps retrying; Prefer multicast is the way out | Not affected |
| Audio description, clean audio, "5.1" | [Not marked](API.md#hls-pmt) | Marked as the broadcaster sends them |
| Teletext, DVB subtitles | Not in the stream | In the stream (not used yet) |
| Needs | Internet only | Working IGMP on the home network; every stream passes the TV's relay |

**History:** until 1.4.2 a stalled HLS stream (~6 – 9 s) or a 2nd HLS error switched to multicast for 30 min, and
`/info` read multicast even in HLS mode, falling back to the HLS probe. That hid which transport was playing, joined
multicast without being asked and needed a 4-state machine.

## <a name="relay"></a>Why a relay, and why on the TV

- **140 of 242 channels are multicast-only** (HLS returns 410), and the web engine can't open `udp://` or `rtp://`
  (eight variants tried). A webOS JS service on the TV joins multicast and serves MPEG-TS on `127.0.0.1:8077`.
- **The relay is also the audio filter:** it drops the other audio PIDs and rewrites the PMT with a new CRC-32. Kept
  packets pass as runs of the input, not copied one by one: a datagram with nothing to drop goes out as itself (on
  12 Dec 39 % of Das Erste's datagrams with four audio tracks, 79 % of SRF 1's).
- <a name="udp-rcvbuf"></a>**A larger UDP receive buffer.** The G5's default socket buffer is 212 KB
  (`net.core.rmem_default`), under 100 ms at 27 Mbit/s: `/proc/net/snmp` counted 788 `RcvbufErrors` (each a lost
  datagram of 7 TS packets) in 3 h of uptime on 12 Dec. Each feed asks for 2 MB; Linux caps it at `rmem_max`
  (512 KB) and doubles it, so ~1 MB, shown per feed as `rcvbuf` in `/stats`.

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

## App

- **Plain DOM, no framework,** bundled by esbuild for Chrome 68 (webOS 5). Packaged apps have no CORS restrictions.
- **AI Magic Remote first:** no colour or INFO keys, TV grabs GUIDE and AI. `▶` = menu, `◀` = guide (`BACK` returns to
  Now first), `OK` = channel list (virtualized; hold `OK` = favourite), `0` = previous channel.
- **Fast zapping:** presses within 400 ms move only the banner; the stream loads 250 ms after the last press.
- **Long-lived sessions:** guide reloads every 3 h, lineup every 6 h, API calls time out at 15 s with 2 retries, and
  transient refresh failures keep the cached 242-channel lineup and SRG FHD streams.
- **Diagnostics & badges:** `4K`/`FHD`/`HD`/`SD` comes from `<video>.videoHeight`, `HEVC`/`H.264`/`MPEG-2` from
  `/info` or `/hlsinfo`; a multicast stream with 0 packets after 6 s shows an IGMP hint. Stream info shows the
  delivery, the last start time, the measured scan and frame rate, and the playing track's measured audio frames
  ([measured audio](#measured-audio)); after a retry also their count on the channel with the reason of the last one
  (the first retry is silent on screen, so this is where it shows).
- **No Settings screen or cross-channel audio memory:** the one setting (**Prefer multicast**) is a row in the ▶ menu;
  filter tabs cover language grouping, and starting on each channel's default track (skipping only track-0 audio
  description like `NAR`) keeps fast live-edge HLS starts.
- **EPG fields are often empty** (credits 19%, age rating 26%; year/pictures never): show only what exists.

## Project

- **Distribution:** Developer Mode sideloading, or on rooted TVs the app's own Homebrew Channel repository (LG Content
  Store is not an option for an unofficial app). `apps.json` on GitHub Pages is static and links to the manifest in the
  latest GitHub release, so the release workflow never has to commit to `main`.
- **Neutral name and id,** no official Init7 assets, streams, broadcast screenshots or telemetry.
- **Desktop Chrome** for UI checks; playback, audio and relay changes always need a real TV.
- **Dependabot alerts on `@webos-tools/cli` are dismissed:** shrinkwrapped dev-only CLI, nothing ships in the `.ipk`.
