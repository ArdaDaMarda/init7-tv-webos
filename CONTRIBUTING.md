# Contributing

Bug reports, compatibility reports for other TVs and pull requests are welcome. For ideas, open a
[feature request](../../issues/new/choose).

## Setup

You need [Node.js](https://nodejs.org) 22+ (24 LTS, see `.nvmrc`), an LG webOS TV in Developer Mode (see the
[README](README.md#developer-mode)) and an Init7 connection.

```sh
npm install                                    # esbuild, ESLint, Prettier and the webOS CLI, all local
npx ares-setup-device -a tv -i "host=<TV-IP>" -i "port=9922" -i "username=prisoner" -i "default=true"
npx ares-novacom -d tv --getkey                # enter the passphrase from the Developer Mode app
npx ares-device -i -d tv                       # should print model and firmware
```

If the key is downloaded but the connection still fails:
`npx ares-setup-device -m tv -i "privatekey=tv_webos" -i "passphrase=<PASSPHRASE>"`.

### Rooted TVs

Port 9922 may be closed on a rooted TV. Register the root SSH login instead, and change the default root password:

```sh
npx ares-setup-device -a tvroot -i "host=<TV-IP>" -i "port=22" -i "username=root" -i "password=<ROOT-PASSWORD>"
```

`ares-install` fails over this login. `npm run dev` and `npm run deploy` then install over SSH by themselves; how and why
is in the comments of `scripts/deploy.mjs`.

## Commands

| Command | What it does |
|---|---|
| `npm run dev [-- --device tv]` | Build with source maps, package, install and launch (or set `TV_DEVICE`) |
| `npm run build` / `npm run package` | Bundle into `build/` / create the `.ipk` and `webosbrew.manifest.json` in `dist/` |
| `npm run deploy` | Install the existing package and launch it |
| `npm run inspect` | Web inspector for the running app (prints a DevTools URL) |
| `npm test` / `npm run check` | Unit tests / lint + format check + tests, same as CI |

## Debugging on the TV

Run `npm run inspect` and open the printed URL in Chrome, or script it:
`node tools/cdp.mjs <ws-url> key:13 wait:500 shot:list.png "eval:App.player.current().name"`. Screenshots show the UI
only; the video plane is blank.

- **`window.App`** has `version`, `player`, `channels`, `epg`, `settings`, `tune(channel)`, `keyLog` (last 40 key codes)
  and `startLog` (last 30 stream starts; `runningMs` is when the picture moves). `App.player.streamInfo()` shows the
  transport, retries and the last retry reason.
- **The relay** answers `fetch('http://127.0.0.1:8077/stats')` from the app's console; all endpoints are in
  [Architecture](docs/ARCHITECTURE.md#relay-srcservice).
- **More helpers,** e.g. to see what a channel or an audio track really carries, are in [tools](tools/README.md).

## Testing without a TV

`npm run build`, then open `build/app/index.html` in Chrome started with `--disable-web-security` and a separate
`--user-data-dir` (the TV ignores CORS for packaged apps). On an Init7 connection the channel list, guide and banner
work; video and the relay need the TV. For scripted checks add `--headless=new --remote-debugging-port=9333` and
drive the page from `http://127.0.0.1:9333/json` with `tools/cdp.mjs`.

## Pull requests

- Run `npm run check`; CI runs the same and builds the `.ipk`.
- Keep pure logic out of DOM modules so it can be unit-tested. No UI framework, no runtime dependencies.
- Test playback changes with **Prefer multicast** off and on: they are
  [separate code paths](docs/DECISIONS.md#delivery-mode).
- Say which TV, webOS version and remote you tested on.
- Never commit decompiled code from the official Init7 apps, stream captures or broadcast screenshots.

## Dependencies

Nothing from `node_modules` ends up in the `.ipk`. LG's `@webos-tools/cli` pins old versions of its own dependencies, so
`overrides` in `package.json` gives it newer ones without known vulnerabilities. On 1 Jan 2027 the packaged files were
identical with and without them. When the CLI itself gets an update, try without `overrides` first and drop what is no
longer needed (`npm audit`). CI only builds the package: after a change to `tar`, which writes it, install it on a TV once
before releasing.

## Releasing

1. `npm version <version> --no-git-tag-version` (sets `package.json` and `package-lock.json`).
2. In `CHANGELOG.md`, add `## [<version>] - <YYYY-MM-DD>` under `## [Unreleased]`.
3. `npm run check`, commit as `Release <version>`, then `git tag v<version>` and push the commit and the tag
   (`git push origin main v<version>`).

The release workflow checks the tag against `package.json` and attaches the `.ipk` and `webosbrew.manifest.json` to a
GitHub Release. Tags are protected, so a broken release needs a new version. The Homebrew Channel repository
(`docs/apps.json`) always points to the latest release and needs no change.
