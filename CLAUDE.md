# CLAUDE.md

Unofficial LG webOS TV app for Init7 TV7: a plain-DOM web UI in `src/app` and a webOS JS service in `src/service`
that relays multicast to HTTP on the TV. Read [docs/DECISIONS.md](docs/DECISIONS.md) before changing behaviour;
[ARCHITECTURE](docs/ARCHITECTURE.md), [API](docs/API.md), [ROADMAP](docs/ROADMAP.md) and
[CONTRIBUTING](CONTRIBUTING.md) cover the rest.

## Commands

```sh
npm run check     # lint + format check + unit tests (same as CI), run before every commit
npm test          # node --test, no TV needed
npm run build     # bundle into build/
npm run package   # build + dist/<appId>_<version>_all.ipk + dist/webosbrew.manifest.json
npm run dev       # dev build, install on the default TV and launch (falls back to SSH on a rooted TV)
npm run inspect   # DevTools tunnel to the running app (~30 s until it prints the URL)
```

Call the webOS CLI as `npx ares-*` (local dev dependency), never globally.

## Layout

- `src/app/js/`: ES modules bundled into one IIFE. `main.js` is the entry and key router; one module per concern.
- `src/service/`: CommonJS. `relay-core.js` = pure helpers (PMT, CRC-32, audio filter, buffer); `service.js` = HTTP
  server and Luna methods.
- `scripts/`: `build.mjs`, `deploy.mjs`, `manifest.mjs` (Homebrew Channel release manifest). App id,
  title and version come only from `package.json`; never hard-code the app id (`__APP_ID__` at build time, `config.js`
  in the app).
- `test/`: unit tests. `service-hls.test.mjs` and `service-relay.test.mjs` run the real relay with stubs (port 8077,
  falling back to an ephemeral port if busy); `player.test.mjs` and `main.test.mjs` test the app against a fake DOM.
- `tools/`: debugging helpers, see `tools/README.md`. `tools/probe/` is not linted.

## Hard rules

- **Native `<video>` only.** DVB codecs (MPEG-2, MP2) don't play in hls.js/MSE.
- **Target `chrome68` (app) and Node 8 syntax (`src/service/`, enforced via ESLint `ecmaVersion: 2017`).** No runtime
  dependencies, no UI framework.
- **Multicast goes through the relay** (`/udp/<group>:<port>`); the web engine can't open `udp://`.
- **Never switch audio tracks inside the webOS player.** It desyncs, and on HLS `selectTrack` froze the picture for
  8 – 12 s. Reload through the relay with only the chosen track by index: `/hls?track=<n>` (HLS) or
  `/udp/<group>:<port>?track=<n>` (multicast). See DECISIONS → [audio switching](docs/DECISIONS.md#audio-switching).
- **`/hls` starts with the two newest segments** (Init7 publishes unevenly; one segment froze the player) and fetches
  only from `*.init7.net`. Parallel download was measured slower. See [hls-relay](docs/DECISIONS.md#hls-relay).
- **A single-track stream that fails twice falls back to the default track** (`nextAfterFailure` in `player-state.js`).
  Keep that path, or a missing track retries for good.
- **Delivery is the user's choice, never switched automatically.** **Prefer multicast** (▶ menu, `preferMulticast` in
  `settings.js`, TV only) plays every channel over multicast; off, HLS where the channel has it (`selectStream` in
  `player-state.js`). Retries and the 12 s stall watchdog stay on the same transport; messages may point to the toggle
  (`status-text.js`) but never flip it. Failures reset only after 10 s of playback (`STABLE_PLAY_S`), not at
  `playing`. See DECISIONS → [delivery-mode](docs/DECISIONS.md#delivery-mode).
- **Empty `<video>` (`attach(null)`) before every relay stream and for the full retry delay** (≥ 1 s), on HLS and
  relay streams alike, to avoid wedging the webOS media pipeline.
- **Relay streams carry `bufferingMinTime: 0`** as a webOS `mediaOption` (`relayType()` in `player.js`); without it
  the player prerolls ~4 s. See DECISIONS → [buffer-option](docs/DECISIONS.md#buffer-option). The relay also keeps the
  current channel's last 6 s and bursts them to each new connection. Only the current channel: more joins cost
  bitrate the whole time.
- **Measure starts with `runningMs`** in `App.startLog`, not `playing`: webOS fires `playing` at the first frame.
- **The relay never buffers without limit:** a client is dropped at a 32 MB backlog (64 MB for `/hls`).
- **Video codec and track labels come from the PMT of the transport that plays:** `/info/<group>:<port>` (multicast)
  or `/hlsinfo?url=<playlist>` (64 KB HLS `Range` probe, `HTTP 206`, remuxed PIDs stripped) for HLS delivery, cached
  30 min per source and never mixed: HLS mode must not join multicast. Init7's HLS PMT has no audio-description /
  clean-audio marking, no AC-3 layout and no teletext/subtitles, and replaces AD languages (SRF 1 `nar` → `deu`); never
  fill those in from multicast. See API → [hls-pmt](docs/API.md#hls-pmt). Special codes (`mis`, `mul`, `und`, `zxx`,
  `nar`, `qaa`–`qtz`) are wildcards when matching; the UI names a code only by its fixed meaning (`NAR`/`qad` →
  "Audio description", `qaa` → "Original audio", `mul`), others are shown as the code.
- **Parse as sent, never guess or correct (yet):** `relay-core.js` reports exactly what the descriptors say. A purpose
  only from a descriptor (supplementary audio, ISO 639 audio type, AC-3 service type), never from a language code;
  user-defined values (editorial `0x17`–`0x1f`) stay unknown; AC-3 `component_type` `0x00` is mono as sent. Known
  broadcaster mistakes (Puls 8 "mono", SRF info "5.1") are shown as sent. `tools/ts-info.py` mirrors the same rules.
- **Measured values only in Stream info:** the relay reads the video sequence header / SPS (scan, frame rate) and the
  audio frame headers (`/measure`, `/hlsmeasure`, `createFrameMeter`), on multicast also the video bitrate, for Stream
  info; labels, menu and banner never use them. The banner shows only resolution (`videoHeight`) and the video codec as tier badges, no audio badge. A
  feed measures only while asked and never joins a group for it. See DECISIONS → [measured-audio](docs/DECISIONS.md#measured-audio).
- **The app stays open for days.** Cached data must expire (guide 3 h, lineup 6 h).
- **EPG optional fields are often empty;** show a detail only when it exists.
- **UI changes:** check in desktop Chrome with `tools/cdp.mjs`, then once on the TV. Playback, audio and relay
  changes always need the TV.
- **Remote:** LG AI Magic Remote. The TV grabs GUIDE, ♡ and AI. ◀ = guide, ▶ = menu, OK = channel list, hold OK =
  favourite.

## Never commit

- Personal setup: TV IPs, Developer Mode passphrases, MAC addresses, e-mail addresses, local paths. Those go in
  `*.local.md` (gitignored).
- Decompiled code from the official Init7 apps, stream captures, or screenshots showing broadcast content. Hide the
  video before taking README screenshots.

## Releasing

Bump `version` in `package.json`, update `CHANGELOG.md`, commit, tag `v<version>`. The release workflow checks the
tag against the version and attaches the `.ipk` and `webosbrew.manifest.json`. Tags are protected: a broken release
needs a new version. `docs/apps.json` is the Homebrew Channel repository (URL in the README, served by GitHub Pages).
Don't move or rename it: TVs have that URL saved. It points to the latest release's manifest and needs no change per release.

@CLAUDE.local.md
