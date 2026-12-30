# Unofficial TV7 App for LG webOS TVs (Init7)

[![Latest release](https://img.shields.io/github/v/release/ArdaDaMarda/init7-tv-webos?style=flat-square&label=Release)](../../releases/latest)
[![CI status](https://img.shields.io/github/actions/workflow/status/ArdaDaMarda/init7-tv-webos/ci.yml?branch=main&style=flat-square&logo=github&label=CI)](../../actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/ArdaDaMarda/init7-tv-webos?style=flat-square&label=License)](LICENSE)
[![Available on Awesome webOS](https://img.shields.io/badge/Available_on-Awesome_webOS-fc60a8?style=flat-square&logo=awesomelists&logoColor=white)](https://tolgakurtuluss.github.io/awesome-webos/)

An unofficial LG webOS TV app for **Init7 TV7**, the IPTV service included with Swiss Init7 fibre connections.
Init7 ships official apps only for Google TV and Apple TV. This app brings TV7 to LG TVs, natively and with
a programme guide.

![Info banner with programme details](docs/screenshots/banner.png)

| Channel list with filters | Programme guide |
|---|---|
| ![Channel list](docs/screenshots/channel-list.png) | ![Programme guide](docs/screenshots/guide.png) |

| Audio tracks | Stream info |
|---|---|
| <img src="docs/screenshots/audio-tracks.png" alt="Audio track list on Das Erste, with audio description, clean audio and Dolby Digital" width="296"> | <img src="docs/screenshots/stream-info.png" alt="Stream info on Das Erste over multicast: delivery, video with measured bitrate, audio, measured audio frame, last start time, stream and app version" width="364"> |

*Both on Das Erste over multicast, as shown on the TV: the broadcaster's audio labels, and Stream info with the
measured video bitrate.*

> **Not affiliated with Init7 or LG.** It works only on an Init7 internet connection, because Init7 grants stream
> access by your connection's IP address. No streams, channel logos or official Init7 assets are bundled. Channel data
> and logos are loaded at runtime from Init7's public endpoints. The app collects **no telemetry**.

## Features

- **All 242 Init7 channels**, including the 140 multicast-only ones, with no extra device and usually no router changes
- **Full HD (1080p HEVC)** for SRF 1, SRF zwei, SRF info, RTS 1, RTS 2, RSI LA 1 and RSI LA 2
- **Fast channel changes:** ~1.3 – 1.8 s on the 102 HLS channels, ~2 – 3.5 s on most multicast channels (up to ~6.5 s on
  some ARD/ZDF channels, [up to ~9 s](docs/DECISIONS.md#multicast-rejoin) when you return to one within ~12 s)
- **Programme guide** with now/next banner, programme details, live picture-in-picture, channel filters, 20:15 and day
  jump, from 6 days back to 6 days ahead
- **Channel list** with logos, what's on now, favourites and filters (All / ★ / DE / FR / IT / EN / World)
- **Audio tracks** with the broadcaster's labels, switched in A/V sync in ~1 – 2.6 s and remembered per channel
- **HLS or multicast, your choice:** **Prefer multicast** in the ▶ menu plays every channel as broadcast, closer to live
  and with [all audio labels](docs/API.md#hls-pmt), but starts slower and needs IGMP on your network
- **Stream info** with what the stream really carries, e.g. "1920×1080i50 · H.264 · 9.0 Mbit/s" (live bitrate on
  multicast) and "AC-3 stereo · 48 kHz"
- Channel number entry, previous channel, resumes the last channel on start
- Designed for the **LG AI Magic Remote** (no colour buttons needed); classic remotes work too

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

The app stays installed only while the Developer Mode **session** is active. Before it runs out, press **Extend** in the
Developer Mode app on the TV (it shows the remaining time) or **Renew session** in webOS Dev Manager. If it expires, the
TV removes the app with its favourites and remembered audio tracks; enable Developer Mode and install again.

## Remote control

<img src="docs/images/lg-ai-magic-remote-mr25.png" alt="LG AI Magic Remote (MR25)" width="110" align="right">

This version is tailored to the **LG AI Magic Remote (MR25)** shipped with 2025 LG TVs (pictured). It has no colour
or INFO buttons, so every function is reachable with the arrows, OK, CH, 123 and the wheel. The **GUIDE** button cannot
be used: on webOS 25/26 the TV catches it and opens its own guide, so the app's guide is on **◀**.

| Button | Live TV | Channel list | Programme guide |
|---|---|---|---|
| ▲ ▼ · CH ∧∨ · wheel | Switch channel | Move (CH = page) | Channel (CH = page) |
| OK | Channel list | Watch · **hold = favourite** | Watch · full details if it isn't on now |
| ◀ | Programme guide | Previous filter | Earlier programme |
| ▶ | Options: audio · favourite · previous · details · guide · prefer multicast · reload · stream info | Next filter | Later programme |
| 123 → digits (→ OK) | Channel by number (`0` = previous channel); OK switches immediately | | |
| BACK | Hide banner · press again for the TV's exit prompt | Close | Filters, Now, 20:15, −1 / +1 day · press again to close |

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

**Multicast freezes about 4½ minutes after changing channel?** The TV is probably not receiving your router's multicast
queries over Wi-Fi. On a FRITZ!Box it stopped after switching the Wi-Fi security from WPA2 + WPA3 to WPA2; a network
cable avoids the Wi-Fi altogether. Turning **Prefer multicast** off helps on channels that also have HLS.
[Details](docs/DECISIONS.md#lost-membership)

## How it works

Init7 sends the broadcasts in their original codecs, which browser players can't decode, so the app uses the TV's native
player. That player can't open multicast and can't switch audio tracks cleanly, so a small relay service on the TV
serves multicast over HTTP and delivers streams with only the chosen audio track. Labels are shown as the broadcaster
sends them, even where they are wrong. More in [Decisions & findings](docs/DECISIONS.md).

## Documentation

- [Decisions & findings](docs/DECISIONS.md): why the app works the way it does, with measurements
- [Architecture](docs/ARCHITECTURE.md): modules and relay endpoints
- [Init7 API notes](docs/API.md): the endpoints the app uses
- [Contributing](CONTRIBUTING.md): building, debugging, releasing
- [Changelog](CHANGELOG.md)

## Deutsch (Kurzübersicht)

**Inoffizielle Open-Source-App für Init7 TV7 auf LG webOS Fernsehern**, ohne Apple TV, Google TV oder externe Box:

- **Alle 242 TV7-Sender**, auch die 140 reinen Multicast-Sender wie ZDFneo, Phoenix, DMAX oder Servus TV.
- **Full HD (1080p HEVC)** für SRF 1, SRF zwei, SRF info, RTS 1, RTS 2, RSI LA 1 und RSI LA 2.
- **Programmführer** mit Live-Bild, Favoriten und Sprachfiltern.
- **Tonspuren** lippensynchron umschaltbar (Dolby Digital, Audiodeskription, Klare Sprache) und pro Sender gemerkt.
- **HLS oder Multicast nach Wahl** mit **Prefer multicast** im ▶-Menü: Multicast ist näher am Live-Signal und zeigt alle
  Tonspur-Bezeichnungen, schaltet dafür etwas langsamer um.

**Installation:** kostenlos über den LG [Developer Mode](#developer-mode) oder auf gerooteten TVs über den
[Homebrew Channel](#homebrew-channel-rooted-tvs). Die App funktioniert nur an einem Init7-Internetanschluss.

## License

[MIT](LICENSE)
