# Decisions & findings

Why the app is built the way it is. Everything here was measured on an LG G5 (webOS 26) unless noted.
Dates are 2026.

## The Init7 service

- **Public API, no DRM.** Access is by IP address, no login. The official Android TV app was checked only for endpoints;
  no code from it is used.
- <a name="codecs"></a>**DVB pass-through codecs.** Streams carry broadcast MPEG-2/H.264/HEVC video and MP2/AC-3 audio.
  Browser MSE players (hls.js) can't decode MPEG-2 or MP2, so every URL goes straight to the TV's native `<video>`.
- **Lineup from the M3U.** The multicast address is the only key shared by the M3U, channel API and EPG, so it is the
  channel id everywhere. Init7's Full HD lists upgrade 7 SRG channels.
- **Replay is not built.** Init7 shut it down on 30 November 2023; see [API notes](API.md#replay).

## <a name="audio-switching"></a>Audio switching: reload, never switch in the player

**Decision:** the app never switches tracks in the LG player. It reloads through the relay with only the chosen track,
by PMT index (`/hls?track=<n>` or `/udp/<group>:<port>?track=<n>`), and the player plays that as its default. A missing
track returns `502`; after two failed starts the player falls back to track 0.

**Why:** `video.audioTracks` and `luna://com.webos.media/selectTrack` caused silence and lost A/V sync. Re-tested with
precautions (`tools/avsync/`), `selectTrack` stays in sync on a relay stream, but on Init7's HLS every switch froze the
picture for 8 – 12 s, even with the same codec.

### <a name="audio-memory"></a>The chosen track is remembered per channel

**Decision:** every channel starts on its default track (track 0) until the user picks another one there. That choice is
kept across restarts (`audio-memory.js`), and the channel then starts directly on `?track=<n>`, with one load. Choosing
the default removes it.

- **Track 0 is never skipped,** also not when it is audio description (Channel 4's `NAR`): until 1.6.0 the app did, but
  only after the full stream had started, so such channels loaded twice on every visit. Pick the main track once instead.
- **Stored as index and language.** HLS and multicast have the same track order, so one entry serves both. The full track
  list is read once the stream plays; if the index is gone or its language differs, the default plays. Special codes
  match any language, as HLS renames some (`nar` → `deu`).
- **A mismatch or a failed start doesn't delete the choice:** a track can be missing for one programme or during a network
  problem. The next visit tries it again.
- **Cost:** on HLS a remembered track plays through the relay from the start, ~12 – 18 s behind live like after a switch
  by hand. Start times with a remembered track are not measured yet.

## <a name="parse-as-sent"></a>Labels show what is sent, nothing guessed

**Decision:** track names, purposes, "5.1" and the video codec come unchanged from the PMT of the transport that plays.
Both transports use the same parser (`audioStreams` in `relay-core.js`; `tools/ts-info.py` mirrors it):

- **A purpose only from a descriptor:** DVB supplementary audio (editorial classification 1 – 3), the ISO 639 audio
  type (2 → clean audio, 3 → audio description) or the AC-3 service type. A language code never sets one; `NAR` stays
  the language `NAR`, which the UI names "Audio description".
- **Spec precedence, not correction:** the supplementary descriptor wins over ISO 639 (EN 300 468), so Das Erste's
  `mis` track reads "Deutsch · Audio description".
- **Unknown stays unknown:** user-defined classifications (`0x17`–`0x1f`) and unmapped stream types give no purpose or
  codec; unknown language codes show as the code. AC-3 `component_type` `0x00` is mono as sent.
- **HLS shows less,** because Init7's remux [drops the descriptors](API.md#hls-pmt). The gaps are never filled from
  multicast.

Verified on 12 Dec on 109 HLS playlists and 235 multicast channels: same track count and order as an independent PMT
dump.

### <a name="pmt-labels"></a>Labels can be wrong, because they describe the channel, not the programme

- **Language tags are fixed per PID.** SRF 1 tags track 2 `eng` permanently; during a German programme it carried the
  same audio as track 1 (correlation 0.997).
- **The AC-3 layout is often missing or wrong.** "5.1" shows only if the AC-3/E-AC-3 descriptor says so (`codecLabel` in
  `tracks.js`); "mono" and "stereo" are never shown. All 150 such tracks against their frame headers on 9 Dec:

| PMT vs frames | Tracks | Label in the app |
|---|---|---|
| Match | 106 | Correct |
| No layout in the PMT | 37 | Never "5.1" |
| PMT 5.1, frames 2.0 (SRF info and SRF info FHD tracks 1 – 2, MTV) | 5 | "5.1" on stereo audio |
| PMT stereo, frames 5.1 (Channel 5 track 2) | 1 | "5.1" missing |
| PMT mono, frames 2.0 or 5.1 (Puls 8 track 1) | 1 | "5.1" missing |

Labels are not corrected from the frames; [Stream info](#measured-audio) shows both.

## <a name="measured-audio"></a>Measured values appear only in Stream info

**Decision:** Stream info reads the stream's own headers: coded size, scan and frame rate ("1920×1080i50 · H.264") and
the playing track's audio frames ("AC-3 stereo · 48 kHz · 384 kbit/s"). Labels, menu and banner never change from a
measurement.

**Why:** it is the diagnostic page, so a mismatch shows next to the sent value instead of silently replacing it.

- **Scan as sent:** interlaced means coded for fields: MPEG-2 `progressive_sequence` 0, H.264 `frame_mbs_only_flag` 0,
  HEVC `general_interlaced_source_flag` (both or neither HEVC source flag: no scan shown). The frame rate shows only if
  sent, and counts fields for interlaced (`1080i50` = 25 frames). Until the first answer, and on desktop, the row shows
  the decoder's size.
- **Multicast (`/measure`):** reads only from the first request until 12 s after the last, each stream at most every
  4 s, from packets the feed receives anyway; it never joins a group. After the first read, video is read again only
  from a PES marked as a keyframe (`random_access_indicator`). 233.50.230.5 marks them only every ~2.7 s.
- **Video bitrate, multicast only:** the feed counts the video's TS packets (188 bytes each, as `tools/ts-info.py`
  does) while it measures; `/measure` divides them by the time since the previous request and shows nothing for a
  window under 0.8 s. Stream info asks every 1 s on multicast and every 5 s on HLS (each answer costs a playlist request
  to Init7 and has no bitrate; counting HLS segments is not worth it), and closes 5 min after the last key. 1 s is
  steady enough: over 30 s, fixed-rate channels stayed within 0.05 Mbit/s (SRF 1 FHD 25.6, Das Erste 9.0), the others
  moved with the picture (SRF 1 3.1 – 7.8, ZDFneo 10.1 – 13.0).
- **The PMT's `maximum_bitrate` (`0x0E`) is not used:** of all 248 multicast channels (2026-12) 163 had none, ~33 a
  ceiling 2 – 30× the real rate (SRF 15 Mbit/s for 3 – 8); it matched only where the rate is fixed.
- **HLS (`/hlsmeasure`):** reads the newest segment with `Range` until every stream has been read (≤ 2 MB; audio frames
  sit up to ~600 KB in), each segment once.
- **What frames can't tell:** AC-3 `bsmod` is 0 on every track, so an audio-description mark that HLS drops can't be
  recovered.
- **Banner:** only resolution (`videoHeight`) and video codec (PMT), coloured on one scale: **S** violet `FHD`, `HEVC`;
  **A** green `HD`, `H.264`; **B** gray `SD`, `MPEG-2`. No audio badge: the track's name is in the ▶ menu, and a
  measured badge would appear late on every channel change.

## <a name="delivery-mode"></a>HLS or multicast is the user's choice: "Prefer multicast"

**Decision:** 102 channels have both HLS and multicast, 140 only multicast. One setting picks the transport, and nothing
crosses between the two: not retries, not track labels.

**Why:** until 1.4.2 the app switched to multicast by itself for 30 min after HLS trouble. That hid which transport was
playing, joined multicast without being asked and needed a 4-state machine.

| | HLS (default) | Multicast (Prefer multicast on) |
|---|---|---|
| Start (`runningMs`) | ~1.3 – 1.8 s | median 3.5 s (1.6 – 6.6 s); [up to ~9 s when returning within ~12 s](#multicast-rejoin) |
| Audio switch | ~1.4 – 1.6 s (FHD ~2 – 2.6 s), then ~12 – 18 s behind live | ~1.1 s, at live |
| Init7's 33-bit PTS bug (A/V `start_time` off by ~95,360 s; picture freezes or loops) | Affected: keeps retrying; Prefer multicast is the way out | Not affected |
| Audio description, clean audio, "5.1" | [Not marked](API.md#hls-pmt) | Marked as the broadcaster sends them |
| Teletext, DVB subtitles | Not in the stream | In the stream ([not used yet](#subtitles)) |
| Needs | Internet only | Working IGMP on the home network; every stream passes the TV's relay |

- **The setting** is a row in the ▶ menu (`preferMulticast` in `settings.js`, kept across restarts, TV only). Changing it
  reloads the channel on the other transport, keeps the chosen audio track and clears everything shown from the old one.
- **Retries** stay on the same transport with backoff (1, 2, 4 … 15 s). A stall reloads after 12 s.
- **Recovered means 10 s of playback** (`STABLE_PLAY_S`), not `playing`, which webOS also fires on a stream that freezes
  right after. Resetting there kept such a stream reloading every ~13 s with no message.
- **Messages point to the remedy, never apply it** (`status-text.js`): try Prefer multicast (from the 2nd HLS retry),
  check IGMP (no packets for 6 s, or [11 s once multicast has worked](#multicast-rejoin)), or relay not running. They stay until the picture moves.
- **A channel that is off air** sends its tables (PAT, PMT, SDT) and null packets but nothing on its video or audio PIDs
  (Deluxe Rap, 2026-12-17: 0.09 Mbit/s instead of ~5). The packets count as "received", so the IGMP check stayed quiet
  and the app showed "Reconnecting… (attempt 7)". After 6 s without picture or sound (`avAgoMs` in `/stats`) the app
  says the channel isn't sending them; it points to no setting, because none helps.

## <a name="relay"></a>Why a relay, and why on the TV

- **140 of 242 channels are multicast-only** (HLS returns 410), and the web engine can't open `udp://` or `rtp://`
  (eight variants tried). A webOS JS service on the TV joins multicast and serves MPEG-TS on `127.0.0.1:8077`.
- **The relay is also the audio filter:** it drops the other audio PIDs and rewrites the PMT with a new CRC-32. Kept
  packets pass as runs of the input, not copied one by one.
- <a name="udp-rcvbuf"></a>**A larger UDP receive buffer.** The G5's default of 212 KB holds under 100 ms at 27 Mbit/s
  and lost 788 datagrams in 3 h (`RcvbufErrors` in `/proc/net/snmp`). Each feed asks for 2 MB and gets ~1 MB (`rcvbuf`
  in `/stats`). With it: 0 errors in 25 min of mostly Full HD; not yet checked over hours.
- <a name="relay-cpu"></a>**Writes are not batched.** The relay takes ~32 % of one of the G5's three cores at 27 Mbit/s,
  with the whole TV ~35 % busy. Batching to 16 KB / 15 ms cut that to ~20 % in a test with `curl` as the client; a ring
  buffer changed nothing (30 %). Not built: no packets are lost, the TV has room, and it would touch a working playback
  path. Worth another look if playback stutters or `RcvbufErrors` rises; batch after the audio filter and flush when a
  stream ends.
- **Node 8 syntax stays.** The G5 runs the service on Node 20.12, but other TVs may have an older Node.

## <a name="multicast-rejoin"></a>Returning to a multicast channel within ~12 s is slow

**Decision:** accepted as a limit outside the app. Only the current channel stays joined. Keeping the previous one
joined for 30 s was considered and dropped: the wait counts from the *leave*, so the slow window would only move from
~2 – 12 s to ~32 – 42 s after the switch, for up to ~27 Mbit/s more in between.

**What happens:** after the TV leaves a group, its data comes back only ~12 s after the *leave*, however early it joins
again. Coming back after 5 s takes up to ~9 s instead of ~3 s; only an immediate return is fast. Measured on 13 Dec on
one TV and one home network:

| Plain UDP socket on the TV, join again after | Until the first datagram |
|---|---|
| First join | 0.1 – 0.5 s |
| 1 s | 3 ms |
| 5 s | **7.0 – 7.1 s** |
| 9 s | 3.1 s |
| 14 s | 0.1 – 0.8 s |
| 20 s | 1.0 s |

In the app, 10 starts each: SRF 1 after ~5 s away took 8.6 s (median `runningMs`), SRF zwei after ~11 s away 2.9 s.

- **Cause not known.** The socket test rules out the app and the relay. What remains is the TV's kernel, the home router
  or switch, or Init7's network.
- **The IGMP hint waits longer once multicast has worked:** 6 s without a packet (`NO_PACKET_MS`) until multicast has
  played for the first time since the app started, then 11 s (`NO_PACKET_EXTRA_MS`), longer than the slowest return
  measured (9.6 s). Until 1.6.0 it came at 6 s always and blamed the router during a slow return. A group that can't be
  joined at all is still reported at 6 s.
- **Not the Wi-Fi problem** that [drops playing channels](#lost-membership): measured again after that was fixed, 7.1 –
  7.2 s after 5 s away (4 of 4), 9.6 s after 3 s.
- **A chosen audio track survives the wait:** `?track=<n>` waits 6 s for the PMT (`UDP_PMT_TIMEOUT_MS`) and two failures
  fall back to the default track. The feed stays joined in between, so both tries cover ~13 s; with the earlier 4 s it
  was ~9 s. Tested on the TV by stopping the relay with a chosen track: kept in 2 of 2.
- **When measuring starts,** stay away from a channel for at least 15 s first. The other multicast start times in
  these docs were taken before this was known and may include the wait.

## <a name="lost-membership"></a>When the network drops a playing channel

**Decision:** the relay joins a channel again when a playing feed gets no packet for 2 s. Once 2 s of new packets are
buffered it ends the connections from before the gap, so the app reloads (`ended`, the normal retry).

**What happens:** on the test network (TV on Wi-Fi) packets stopped ~260 s after the join, the standard IGMP membership
timeout, and ~2 s after another device left the same group. A plain UDP socket on the TV lost RTL after 260.2 s too, so
it isn't the relay; a Mac on the same Wi-Fi kept a channel for 300 s. The socket still looks joined, and from 1.1.0 to
1.5.0 a reload reused the open feed, so every retry replayed the same old 6 s until another channel was chosen.

- **Cause on that network:** with the FRITZ!Box on WPA2 + WPA3, the G5 received no Wi-Fi multicast or broadcast frames at
  all. Wi-Fi encrypts those with a group key shared by all devices (GTK) and unicast with a key per device (PTK); only
  the group traffic was lost.
  - The video still arrived because the FRITZ!Box converts it to unicast. Its IGMP queries (to `224.0.0.1`, every 125 s)
    stay multicast, so the TV never saw or answered them. After two missed queries plus the response time
    (2 × 125 s + 10 s = 260 s) the router stopped the stream.
  - **Suspected trigger: PMF** (protected management frames). In the mixed mode the TV was connected with WPA2 and PMF on
    (`pmf=1`). On WPA2 only, without PMF, the queries arrived and a channel played 9 min 41 s without a rejoin.
  - **Not proven:** the switch also forced a new Wi-Fi connection with a fresh group key, which may be what helped. PMF
    was not tested on its own. Check `rejoins` again after hours and a standby.
- **Rejoining takes time:** packets came back 7.9 – 9.2 s after the rejoin, 10 – 11.4 s after they stopped (6 of 6, plain
  sockets). Leaving again could restart that wait, so the next attempt comes after 15 s.
- **Why a reload:** a player that continued across the gap stuttered, its clock advancing 0.7 – 1.4 s per second for
  minutes. Holding 3 s and sending them in one burst didn't help; the player skipped them. After a reload the clock was
  as even as before the gap.
- **Only a feed that has had packets** is joined again; a slow first join is left alone.
- **Not prevented, only recovered:** renewing the membership before the timeout is not built.
- `/stats` counts `rejoins` per channel.

## <a name="subtitles"></a>Subtitles: both types play in sync, but not next to each other

**Not built yet.** The TV's player shows teletext and DVB subtitles, switched on from the app with
`luna://com.webos.media/setSubtitleEnable`, then `selectTrack { type: "text", index }` (`video.textTracks` stays
empty). Measured on the G5 on 25 Dec 2026, TV screenshots against a recording of the same channel:

| Channel | Announced subtitles | Teletext against the picture | DVB against the picture |
|---|---|---|---|
| E4 | both | +0.05 s | +12 to +43 s |
| NDR | both | nothing shown | +23 to +30 s |
| BBC Two | both | in sync (17 Dec, by eye) | +66 to +68 s (2 lines) |
| ZDFneo | DVB only | – | +0.34 s |
| France 2 | DVB only | – | +0.25 s |
| Film 4 | DVB only | – | +0.26 s |
| SRF zwei | teletext only | −0.21 s | – |
| Rai 1 | teletext only, [wrong clock](SUBTITLES.md) | −0.7 s (3 lines) | – |

- **DVB is late only where the PMT also announces teletext subtitles.** The player then holds back 15 DVB packets: on
  E4 each of 16 lines appeared exactly when the 15th packet after it arrived, on NDR and BBC Two after 14 or 15. The
  delay therefore depends on how much is said. The DVB page timeout has nothing to do with it (ZDFneo: 65 s, in sync).
- **Fix, tested with a relay on a PC:** take the teletext stream out of the PMT and the stream. DVB was then +0.07 s
  on E4 and +0.24 s on NDR; the same detour with teletext left in was late again. It is the same idea as for
  [audio](#audio-switching): the player gets only the chosen track.
- **NDR's teletext** (page 150, announced as type 5, hearing impaired) stayed empty as sent. It was in sync (−0.19 s)
  once the relay announced only that page, as type 2, without DVB. Which of these changes did it is open, and so is
  whether other type 5 channels are affected.
- **Hidden teletext pages** ([list](SUBTITLES.md#hidden)): announcing ZDFneo's page 777 the same way showed only a
  rolling page header. Not needed there, as DVB works.
- **Check the screen, not the reply:** calls report success either way. As root,
  `com.webos.service.capture/executeOneShot` captures the subtitles alone with `GRAPHIC`, and picture plus subtitles
  with `DISPLAY`.
- **Plan:** multicast only (HLS drops both, [API](API.md#hls-pmt)). Teletext where the PMT lists it (descriptor
  `0x56`, type 2 or 5), else DVB (`0x59`), with the relay passing on only that track. `/info` reports neither yet.
  Re-apply after each reload (new `mediaId`). What each channel sends is in [Subtitles](SUBTITLES.md).

## Relay tricks

- <a name="buffer-option"></a>**No pre-roll (`bufferingMinTime: 0`).** Relay streams use
  `video/mp2t;mediaOption={"option":{"bufferControl":{"userBufferCtrl":true,"bufferingMinTime":0}}}` (undocumented key
  from `libpf`). It cut cold multicast starts from 5.0 – 6.3 s to a median of 3.5 s without stalls; the longest are on
  ARD/ZDF due to keyframe intervals. `preBufferTime` (minimum 3 s) and `lowDelayMode` had no effect; a value of 3000
  (seconds) never started.
- **`playing` is not the start.** webOS fires it at the first frame, ~0.6 s on HLS, before playback moves. Always
  measure `runningMs` in `App.startLog`.
- **Empty `<video>` before every relay stream and during retries** (≥ 1 s, on HLS too). Skipping `attach(null)` saved no
  time and once left every channel black until the app was backgrounded.
- <a name="stream-buffer"></a>**Burst of the last 6 s.** The relay keeps the current channel's last 6 s (≤ 24 MB, flushed
  in 256 KB batches), so a multicast reload or `?track=n` switch takes ~1.1 s.
- **The PMT is parsed once per feed** (`feed.pmt`) and not refreshed: scanning every packet costs CPU, and track lists
  rarely change mid-feed. Requests on a just-joined feed wait for that PMT (normally ~0.1 s; `?track=n` at most 6 s, so a
  missing track still gets `502`) and keep the feed joined. Waiters are answered one at a time, so an `/info` answered
  first can't close the feed under a stream still waiting.
- <a name="one-join"></a>**One join per channel, only the current one.** All connections share a feed; idle feeds close
  after 10 s, or at once when another channel starts. Pre-joining neighbours would cost ~11 Mbit/s all the time. The
  price is a [slow return within ~12 s](#multicast-rejoin).
- **Answer the probe at once.** webOS opens every stream a second time as a probe and waits for it before starting.
- **Bounded memory.** Clients are dropped at 32 MB backlog (64 MB for `/hls`, whose two FHD start segments are ~40 MB).
  Only IPv4 multicast addresses and `https://*.init7.net` URLs are accepted.

### <a name="hls-relay"></a>Audio switch on HLS channels: `/hls`

The relay fetches Init7's MPEG-TS segments, filters them by track index and streams them continuously. The picture moves
after ~1.4 – 1.6 s in HD and ~2 – 2.6 s in Full HD, in sync.

- **Two newest segments at start** (~12 – 18 s behind live): Init7 publishes unevenly (up to 10 s apart); one segment
  froze playback for 6 s.
- **3 s response cache:** avoids downloading the segments again for the player's probe (saved 2.2 – 4 s).
- **A failed segment** is retried once after 0.3 s, then skipped.
- **The last 30 segments are remembered,** so an outdated playlist can't bring an old one back (a safeguard, not seen on
  Init7). Not by `#EXT-X-MEDIA-SEQUENCE`: if a restarted stream counted from a lower number, playback would wait for
  good.
- **A segment is sent only once it is complete.** Passing it on as it arrives would save at most ~0.8 s of the ~2 – 2.6 s in
  Full HD (19 MB segments), but one that fails halfway could no longer be fetched again.
- **Tried and dropped:** parallel segment download (slower: 1.7 vs 1.4 s, FHD 3.1 vs 2.1 s), demand-paced fetches (no
  gain), and keeping a multicast join open alongside HLS (wastes bitrate).

## App

- **Plain DOM, no framework,** bundled by esbuild for Chrome 68 (webOS 5). esbuild lowers only the JavaScript: the CSS
  is shipped as written, so it uses nothing newer than Chrome 68 (no flexbox `gap`, which needs Chrome 84). Packaged
  apps have no CORS restrictions.
- **AI Magic Remote first:** no colour or INFO keys, and the TV grabs GUIDE and AI, so every function is on the arrows,
  OK and digits.
- **Descriptions are shown in full on request,** in Programme details and on OK in the guide. Cut to four lines, 15 of the 18
  at 20:15 on the first 20 channels were incomplete in the guide's preview (22 Dec; 67 of 198 on all channels). The panel
  grows instead of scrolling; a text too long for the screen gets a smaller font.
- **BACK in the guide goes to the toolbar,** then closes: from channel 120 it was out of reach with the arrows, and ◀ ▶ stay
  for scrolling through time.
- <a name="guide-data"></a>**The guide goes 6 days back and 6 ahead,** to look up what was on; past programmes can't be
  played, so OK shows their details. Init7's data was complete from ~7.5 days back (241 channels, 28 Dec). Loaded blocks
  stay in memory (user's choice) and are dropped 6.5 days after their end. A block is final once it was loaded after its
  end; one loaded earlier is loaded again when shown, as its schedule may have changed.
- **Every window closes by itself,** as a still image left for hours is bad for an OLED and goes stale: banner 6 s, ▶ menu
  15 s, channel list 1 min, Programme details 2 min (the longest text on 22 Dec had 427 words), guide and Stream info
  5 min after the last key. All close when the app goes to the background.
- **▶ in the ▶ menu only opens submenus (›),** as one press too many would reload the stream or change the delivery.
- **Choosing the channel that already plays doesn't reload it** (`player.isPlaying`), so OK, OK shows the banner. It does if
  the picture isn't moving, when a fresh start is what the user wants.
- **Fast zapping:** presses within 400 ms move only the banner; the stream loads 250 ms after the last press, or at once on
  any other key.
- **No stream in the background:** `player.suspend()` blocks every start until `resume()`. A relay that gets ready late, a
  fast zap or a channel number still pending only changes the channel, which plays on return.
- **Long-lived sessions:** guide reloads every 3 h, lineup every 6 h, API calls time out at 15 s with 2 retries, and
  transient refresh failures keep the cached lineup. Guide hours that fail to load are asked for again after 5 s at the
  earliest, in the open guide with the 30 s housekeeping: it redraws on every failure and would otherwise ask at once.
- **No Settings screen or cross-channel audio memory:** the one setting is a row in the ▶ menu. A chosen audio track is
  [remembered for its channel only](#audio-memory), so all other channels keep their fast HLS starts.
- **EPG fields are [often empty](API.md#epg-fields):** show only what exists.

## Project

- **Distribution:** Developer Mode sideloading, or on rooted TVs the app's own Homebrew Channel repository (LG Content
  Store is not an option for an unofficial app). `apps.json` on GitHub Pages is static and links to the manifest in the
  latest GitHub release, so the release workflow never has to commit to `main`.
- **Neutral name and id,** no official Init7 assets, streams, broadcast screenshots or telemetry.
- **Dependabot alerts are in development tools only:** nothing from `node_modules` ships in the `.ipk`; see
  [dependencies](../CONTRIBUTING.md#dependencies).
