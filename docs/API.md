# Init7 TV7 API notes

These are the public endpoints the app uses, as observed while building it. They are **undocumented and may change**.
Access is granted by the client's IP address: the client must be on an Init7 connection (IPv4 or IPv6). There is
no login, no API key and no DRM.

Base URL: `https://api.tv.init7.net/api/`. Lists use Django REST pagination
(`?limit=&offset=` → `{ count, next, previous, results }`).

| Endpoint | Used for | Notes |
|---|---|---|
| `GET v4/allowed/` | Access check | `{ ip, allowed, authenticated, replay_grant, feature_flags }`. Without a replay subscription: `authenticated: false`, `replay_grant: null` |
| `GET tvchannel/?lang_order=de&limit=200` | Channels with HLS (102) | `pk`, `name`, `canonical_name`, `hd`, `src` (`udp://@233.50.230.x:5000`), `hls_src`, `has_hls`, `logo`, `visible`, `ordernum`, `langordernum`, `country`, `language`, `has_replay`, `changed` |
| `GET epg/?stop__gte=<iso>&start__lte=<iso>&limit=500` | Programme guide, all channels | Optional `channel=<pk>`. Each entry: `pk`, `timeslot {lower, upper}`, `title`, `sub_title`, `desc`, `categories`, the [optional fields](#epg-fields) below, and a nested `channel` object (including its `src`) |
| `GET live/?channel=<pk>` | HLS playlist | MPEG-TS segments of ~6 s. Returns **HTTP 410** for multicast-only channels. Init7's HLS remuxers occasionally hit a 33-bit PTS wrap bug (~26.5 h A/V offset) while multicast stays clean; see [HLS fallback](DECISIONS.md#hls-fallback) |
| `https://api.init7.net/tvchannels.m3u` | Full lineup (242) | `tvg-logo`, `tvg-name`, `group-title` (language), multicast URL |
| `https://www.init7.net/files/srg-fhd-mc.m3u`, `…/srg-fhd-hls.m3u` | Full HD versions of SRF 1, SRF zwei, SRF info, RTS 1, RTS 2, RSI LA 1, RSI LA 2 | Not in the main lineup. Own multicast groups (e.g. SRF 1 FHD `233.50.230.1`, regular `.80`) and HLS on `vtvapi03.sys.init7.net`. HEVC 1920×1080 at 50 fps, ~27 Mbit/s; the regular versions are H.264 1280×720, ~5.7 Mbit/s. Same audio tracks. Matched to the regular channel by `tvg-name` (`SRF1.ch`); the lines have a stray `"` before `tvg-name` |

Init7's HLS playlists (regular and FHD) are single media playlists: every segment carries all audio tracks, there
are no separate audio renditions (`EXT-X-MEDIA`). `https://api.init7.net/tvchannels.m3u?rp=true` lists the same 102
HLS URLs as `tvchannel/`; `https://api.init7.net/tvchannels.xspf` has the same 242 multicast channels as the M3U, for
VLC (with `network-caching=1000`).

Not used: `replay/` (needs a replay entitlement), `chunk/`, `credit/`. `GET /api/` lists the endpoints.

## EPG fields

A 6-hour window across all channels holds about 2,650 programmes, roughly 3 MB of JSON in 6 pages of 500 (the response
is not compressed). Much of that is the full `channel` object repeated in every entry.

How often the optional fields were filled, in a sample of 500 current programmes:

| Field | Filled | Example / notes |
|---|---|---|
| `categories` | 88% | `["Series", "Crime"]`, English names |
| `country` | 78% | `"Deutschland"`, `"Vereinigte Staaten & Deutschland"` (free text) |
| `sub_title` | 72% | Episode title |
| `episode_num` + `episode_num_system` | 45% | Always `xmltv_ns`: zero-based `season.episode/total.part`, e.g. `"6.0."`, `"3.4/5."`, `"7.."`. Some entries carry a year as the season (`"2025.."`) |
| `rating` + `rating_system` | 26% | System is always `"age"`; rating `"0"`, `"7"`, `"12"`, `"16"` … |
| `subtitles` | 25% true | Boolean: the programme is broadcast with subtitles |
| `credits` | 19% | `[{ position, name }]` with `actor`, `director`, `host`, `guest`, `writer`, `producer`, `editor` |
| `date`, `icons`, `star_rating`, `premiere` | 0% | Present but never filled |

## Replay

Not implemented and not testable without a replay subscription; noted here from the official Android app (v1.2.5).

- Replay is a paid add-on. The official app links a device by QR code and PIN and then stores a token. Channels
  report `has_replay: true` only for accounts with a grant.
- A programme is played from `GET replay/?channel=<pk>&start=<iso>&stop=<iso>`, with the programme's EPG start and
  stop times. It is an HLS playlist like `live/`.
- With a grant, the official app plays even the *current* programme through this endpoint and queues the next
  programme behind it. That is how it offers pause, seek and restart on live TV.

## Streams

- HLS: `#EXT-X-VERSION:6` with 6 s TS segments from `*.cache.tv.init7.net`. Playlists have no `#EXT-X-STREAM-INF` /
  `CODECS=` tags; segments support `HTTP 206` byte-range requests with PAT and PMT at byte 0 (used by `/info`'s 64 KB
  fallback when multicast is unreachable).
- Multicast: raw MPEG-TS over UDP, `233.50.230.0/24`, port 5000
- Codecs are broadcast originals (see [decisions](DECISIONS.md#codecs))
- HLS is a remux with renumbered PIDs (audio from 257) and without the audio purpose (`0x7f`) or AC-3 channel (`0x6a`)
  descriptors. Multicast keeps the original PIDs and descriptors (e.g. Das Erste: "Audio description for the visually
  impaired", "Clean audio for the hearing impaired") plus DVB teletext.
