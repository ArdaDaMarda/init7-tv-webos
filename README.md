# Unofficial TV7 App for LG webOS TVs (Init7)

An unofficial LG webOS TV app for **Init7 TV7**, the IPTV service included with Swiss Init7 fibre connections.
Init7 ships official apps only for Google TV and Apple TV. This app brings TV7 to LG TVs, natively and with
a programme guide.

![Info banner with programme details](docs/screenshots/banner.png)

| Channel list with filters | Programme guide |
|---|---|
| ![Channel list](docs/screenshots/channel-list.png) | ![Programme guide](docs/screenshots/guide.png) |

<img src="docs/screenshots/audio-tracks.png" alt="Audio track list on Das Erste, with audio description, clean audio and Dolby Digital" width="404">

*The audio track list on Das Erste over multicast, as shown on the TV. Over HLS, Init7 doesn't send the audio
description and clean audio labels.*

## Features

- **All 242 Init7 channels**: 102 via HLS (start in ~1.3 – 1.8 s until the picture moves) and 140 multicast-only
  channels through a small relay on the TV itself (~2 – 3.5 s, some ARD/ZDF channels up to ~6.5 s). No extra device or
  router changes. When you zap quickly, only the channel you stop on loads.
- **HLS or multicast, your choice:** **Prefer multicast** in the ▶ menu plays the 102 HLS channels over multicast too:
  the broadcast as sent, with all audio labels and closer to live, but slower to start and dependent on IGMP. The
  setting is kept, and the app never switches between the two by itself; if one keeps failing, the message says so and
  points to the setting.
- **Full HD (1080p HEVC)** upgrade for SRF 1, SRF zwei, SRF info, RTS 1, RTS 2, RSI LA 1 and RSI LA 2 (replacing
  their regular 720p feeds)
- **Programme guide** with now/next banner, programme details, live picture-in-picture, channel filters and day jump
- **Channel list** with logos, what's on now, favourites and filters (All / ★ / DE / FR / IT / EN / World)
- **Audio track list** with the broadcaster's labels ("Deutsch · Audio description", "Dolby Digital 5.1"; on HLS
  channels only with Prefer multicast, because Init7's HLS drops them, see [API notes](docs/API.md#hls-pmt)). Switching
  stays in A/V sync and takes ~1.1 s on multicast and ~1.4 – 1.6 s on HLS channels (~2 – 2.6 s in Full HD; after a
  switch on HLS, playback runs ~15 s behind live). Each channel starts on its default audio track.
- Channel number entry, previous channel (`0` or `▶`), resumes the last channel on start
- **Stream info** with what the playing stream really carries, read from its own headers: "1920×1080i50 · H.264" or
  "1280×720p50 · H.264", and the audio, e.g. "AC-3 stereo · 48 kHz · 384 kbit/s" (also where the broadcaster declares
  5.1)
- Controls designed for the **LG AI Magic Remote** (no colour buttons needed); classic remotes work too

> **Not affiliated with Init7 or LG.** It works only on an Init7 internet connection, because Init7 grants stream
> access by your connection's IP address. No streams, channel logos or official Init7 assets are bundled. Channel data
> and logos are loaded at runtime from Init7's public endpoints. The app collects **no telemetry**.

## How it works

Init7 passes DVB broadcasts through unchanged (MPEG-2/H.264/HEVC, MP2/AC-3), which browser players can't decode, so the
app uses the TV's native player. That player has two limits, which a small relay service on the TV works around:

- It can't open multicast (`udp://`). The relay joins the multicast group and serves the stream over HTTP.
- Switching audio tracks inside it loses A/V sync or freezes the picture. The relay delivers a stream with only the
  chosen track instead, for HLS channels by fetching and filtering Init7's segments itself.

HLS and multicast are kept apart: each channel plays one of them, chosen by **Prefer multicast**, and its track labels
come from the same transport. Init7's HLS is a remux that drops the audio description and clean audio markers, the
Dolby Digital channel layout, teletext and subtitles; multicast carries the broadcast unchanged.

Track names, audio-description marks and "5.1" are shown exactly as the broadcaster sends them, even where they are
wrong (SRF info declares 5.1 and sends stereo); nothing is guessed or corrected. Only Stream info shows what the
stream really carries, so a mismatch is visible there next to the sent label.

The player would also preroll ~4 s before it starts a live stream; the app turns that off with an undocumented
webOS player option. The relay keeps the last 6 s of the channel and sends them at once, so a reload or an audio
switch on a multicast channel takes ~1 s. Details: [Decisions & findings](docs/DECISIONS.md).

## Install

There are two ways to install the app:

- **Rooted TV with Homebrew Channel:** [add the app's repository](#homebrew-channel-rooted-tvs) and install and update
  it on the TV itself, without a computer.
- **Any other LG webOS TV:** [Developer Mode](#developer-mode) and a computer.

### Homebrew Channel (rooted TVs)

1. On the TV, open **Homebrew Channel** → gear icon (Settings) → **Add repository**.
2. Enter this URL and confirm with **Add repository**:
   ```
   https://ardadamarda.github.io/init7-tv-webos/apps.json
   ```
3. Go back to the app list, open **TV for Init7** and press **Install**.

**Updates:** open **TV for Init7** in Homebrew Channel again and press **Update**. The button is greyed out when the
latest version is already installed; press `5` on the remote to reinstall it.

On a rooted TV the app stays installed without a Developer Mode session. It is not in Homebrew Channel's default
repository yet, so it only shows up after step 2. To install the `.ipk` by hand, see
[Contributing](CONTRIBUTING.md#rooted-tvs).

### Developer Mode

This is free: you need an LG account and LG's "Developer Mode" app from the LG Content Store.

1. **Enable Developer Mode**
   1. Sign in at <https://webostv.developer.lge.com> with your LG account. On the first sign-in, accept the developer
      terms.
   2. On the TV, install **Developer Mode** from the LG Content Store, sign in, switch **Dev Mode Status → ON**
      (the TV restarts), then switch **Key Server → ON**.
2. **Get the app:** download the latest `.ipk` from the
   [Releases](../../releases) page, or [build it yourself](CONTRIBUTING.md).
3. **Install it** with one of these:
   - **webOS Dev Manager**, a community desktop tool with a GUI: add the TV, then install the `.ipk`.
   - **The webOS CLI** ([Node.js](https://nodejs.org) required):
     ```sh
     npx -p @webos-tools/cli ares-setup-device   # add your TV interactively (user "prisoner", port 9922)
     npx -p @webos-tools/cli ares-novacom --device <name> --getkey   # enter the passphrase shown on the TV
     npx -p @webos-tools/cli ares-install --device <name> io.github.ardadamarda.init7tv_<version>_all.ipk
     ```

#### Keep Developer Mode alive

Apps installed this way stay installed only while the Developer Mode **session** is active. The Developer Mode app on
the TV shows the remaining time. **Press "Extend" there before it runs out.** A calendar reminder helps. If the session
expires, the TV removes the app and its favourites; re-enable Developer Mode and install again.

## Remote control

<img src="docs/images/lg-ai-magic-remote-mr25.png" alt="LG AI Magic Remote (MR25)" width="110" align="right">

This version is tailored to the **LG AI Magic Remote (MR25)** shipped with 2025 LG TVs (pictured). It has no colour
or INFO buttons, so every function is reachable with the arrows, OK, CH, 123 and the wheel. The **GUIDE** button cannot
be used: on webOS 25/26 the TV catches it and opens its own guide, so the app's guide is on **◀**.

| Button | Live TV | Channel list | Programme guide |
|---|---|---|---|
| ▲ ▼ · CH ∧∨ · wheel | Switch channel | Move (CH = page) | Channel (▲ at top = filters & day · CH = page) |
| OK | Channel list | Watch · **hold = favourite** | Watch (if on now) |
| ◀ | Programme guide | Previous filter | Earlier programme |
| ▶ | Options: audio · favourite · previous · details · guide · prefer multicast · reload · stream info | Next filter | Later programme |
| 123 → digits (→ OK) | Channel by number (`0` = previous channel); OK switches immediately | | |
| BACK | Hide banner · press twice to exit | Close | Back to Now · press again to close |

Remotes with colour buttons: red = favourite, green = audio, blue = guide; INFO = programme details.
The pointer works as well: click rows, guide cells, or the picture.

## Compatibility

| TV | webOS | Status |
|---|---|---|
| LG OLED65G59LS (G5, 2025), firmware 43.21.77 | webOS 26 | ✅ |
| LG OLED65G67LW (G6, 2026), firmware 43.21.79 | webOS 26 | ✅ |
| LG OLED65C27LA (C2, 2022), firmware 43.22.27 | webOS 26 | ✅ |

Other models are untested: the code targets webOS 5, but codec and multicast support may differ. Please report your
TV in a [compatibility issue](../../issues/new/choose).

## Documentation

- [Decisions & findings](docs/DECISIONS.md): the LG player's limits, the relay and its tricks
- [Architecture](docs/ARCHITECTURE.md): modules and relay endpoints
- [Init7 API notes](docs/API.md): the endpoints the app uses
- [Roadmap](docs/ROADMAP.md): status, open tests, ideas
- [Contributing](CONTRIBUTING.md): building, deploying, debugging

## Review

On 2026-11-13 and 14 the codebase was reviewed with Anthropic's Claude Fable 5.2 model. The resulting fixes are in
versions 1.1.0 and 1.2.0 of the [changelog](CHANGELOG.md).

## Deutsch (Kurzübersicht)

**Inoffizielle Open-Source-App für Init7 TV7 auf LG webOS Fernsehern** (z. B. LG OLED C2 / G5 / G6 mit webOS 26):

- **Alle 242 TV7-Sender** (102 HLS-Sender + 140 reine Multicast-Sender wie ZDFneo, Phoenix, DMAX, Servus TV) direkt
  auf dem LG TV über ein kleines lokales Relay — ohne Apple TV, Google TV oder externe Box.
- **Full HD (1080p HEVC)** für SRF 1, SRF zwei, SRF info, RTS 1, RTS 2, RSI LA 1 und RSI LA 2.
- **EPG / Programmführer** mit Live-Bild-in-Bild, Favoriten, Sprachfiltern und lippensynchroner Tonspur-Auswahl
  (inkl. Dolby Digital, Audiodeskription, Klare Sprache).
- **HLS oder Multicast nach Wahl:** Mit **Multicast bevorzugen** („Prefer multicast“ im ▶-Menü) laufen auch die
  HLS-Sender über Multicast — näher am Live-Signal und mit allen Tonspur-Bezeichnungen (Init7s HLS lässt
  Audiodeskription, Klare Sprache und 5.1 weg), dafür etwas langsamer beim Senderwechsel. Die Einstellung bleibt
  gespeichert; die App wechselt nie von selbst.
- **Installation:** Kostenlos über den LG **Developer Mode** (`.ipk` aus den [Releases](../../releases)) oder auf
  gerooteten LG TVs direkt am Fernseher: im Homebrew Channel unter Einstellungen (Zahnrad) → **Add repository** die
  Adresse `https://ardadamarda.github.io/init7-tv-webos/apps.json` eintragen, dann **TV for Init7** öffnen und
  **Install** drücken. Funktioniert ausschliesslich an einem Init7-Internetanschluss (ohne Login,
  ohne DRM).

## License

[MIT](LICENSE)
