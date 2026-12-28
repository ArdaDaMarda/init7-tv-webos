# CLAUDE.md

Unofficial LG webOS TV app for Init7 TV7: a plain-DOM web UI in `src/app` and a webOS JS service in `src/service`
that relays multicast to HTTP on the TV. Read [docs/DECISIONS.md](docs/DECISIONS.md) before changing behaviour: it
holds the reasons and measurements behind the rules below. [ARCHITECTURE](docs/ARCHITECTURE.md), [API](docs/API.md) and
[CONTRIBUTING](CONTRIBUTING.md) cover the rest.

## Commands

```sh
npm run check     # lint + format check + unit tests, run before every commit (CI also runs npm run package)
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
- `scripts/`: `build.mjs`, `deploy.mjs`, `manifest.mjs` (Homebrew Channel manifest). App id, title and version come
  only from `package.json`; never hard-code the app id (`__APP_ID__` at build time, `config.js` in the app).
- `test/`: unit tests. `service-*.test.mjs` run the real relay with stubs (port 8077, else an ephemeral port);
  `player.test.mjs` and `main.test.mjs` test the app against a fake DOM.
- `tools/`: debugging helpers, see `tools/README.md`. `tools/probe/` is not linted.

## Hard rules

- **Native `<video>` only.** DVB codecs (MPEG-2, MP2) don't play in hls.js/MSE.
- **Target `chrome68` (app) and Node 8 syntax (`src/service/`, ESLint `ecmaVersion: 2017`).** CSS too: esbuild doesn't
  lower it, so no flexbox `gap`. No runtime dependencies, no UI framework.
- **Multicast goes through the relay** (`/udp/<group>:<port>`); the web engine can't open `udp://`.
- **Never switch audio tracks inside the webOS player.** Reload through the relay with only the chosen track by index:
  `/hls?track=<n>` or `/udp/<group>:<port>?track=<n>` ([audio switching](docs/DECISIONS.md#audio-switching)).
- **`/hls` starts with the two newest segments,** downloads one at a time and fetches only from `*.init7.net`
  ([hls-relay](docs/DECISIONS.md#hls-relay)).
- **A single-track stream that fails twice falls back to the default track** (`nextAfterFailure` in
  `player-state.js`), or a missing track retries for good.
- **Channels start on track 0 unless the user chose another there** (`audio-memory.js`, kept across restarts); never skip
  or pick a track automatically ([audio-memory](docs/DECISIONS.md#audio-memory)).
- **Delivery is the user's choice, never switched automatically** (**Prefer multicast**, `preferMulticast` in
  `player.js`; `selectStream` in `player-state.js`). Retries and the 12 s stall watchdog stay on the same transport;
  messages (`status-text.js`) may point to the toggle but never flip it. Failures reset only after 10 s of playback
  (`STABLE_PLAY_S`), not at `playing` ([delivery-mode](docs/DECISIONS.md#delivery-mode)).
- **Empty `<video>` (`attach(null)`) before every relay stream and for the full retry delay** (≥ 1 s), on HLS too:
  skipping it can wedge the webOS media pipeline.
- **Relay streams carry `bufferingMinTime: 0`** (`relayType()` in `player.js`,
  [buffer-option](docs/DECISIONS.md#buffer-option)). The relay keeps and bursts the last 6 s of the current channel
  only: joining more costs bitrate the whole time.
- **Measure starts with `runningMs`** in `App.startLog`, not `playing` (fired at the first frame).
- **The relay never buffers without limit:** a client is dropped at a 32 MB backlog (64 MB for `/hls`).
- **Codec and track labels come from the PMT of the transport that plays:** `/info/<group>:<port>` (multicast) or
  `/hlsinfo?url=<playlist>` (HLS, remuxed PIDs stripped), cached 30 min per source, never mixed: HLS mode must not join
  multicast, and what Init7's HLS PMT drops is never filled in from multicast ([hls-pmt](docs/API.md#hls-pmt)).
  Special codes (`mis`, `mul`, `und`, `zxx`, `nar`, `qaa`–`qtz`) are wildcards when matching; the UI names a code only
  by its fixed meaning (`NAR`/`qad` → "Audio description", `qaa` → "Original audio", `mul`), others as the code.
- **Parse as sent, never guess or correct:** `relay-core.js` reports what the descriptors say, a purpose only from a
  descriptor, never from a language code; broadcaster mistakes are shown as sent. `tools/ts-info.py` mirrors these
  rules ([parse-as-sent](docs/DECISIONS.md#parse-as-sent)).
- **Measured values only in Stream info** (`/measure`, `/hlsmeasure`, `createFrameMeter`): labels, menu and banner
  never use them, and a feed measures only while asked, never joining a group for it
  ([measured-audio](docs/DECISIONS.md#measured-audio)).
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

1. `npm version <version> --no-git-tag-version` (sets `package.json` and `package-lock.json`).
2. In `CHANGELOG.md`, add `## [<version>] - <YYYY-MM-DD>` under `## [Unreleased]`.
3. `npm run check`, commit as `Release <version>`, tag `v<version>`, push the commit and the tag.

The release workflow checks the tag against `package.json` and attaches the `.ipk` and `webosbrew.manifest.json`.
Tags are protected: a broken release needs a new version. `docs/apps.json` is the Homebrew Channel repository (URL in
the README, served by GitHub Pages): don't move or rename it, TVs have that URL saved. It points to the latest
release's manifest and needs no change per release.

@CLAUDE.local.md
