# Gaps to the official app

What Init7's official Android TV app can do that this app can't, and the other way round. Compared on 24 Dec 2026: this
app 1.7.0 against the official app 1.2.5 (build 170850).

**How it was compared:** by reading the official app's code, not by running it. The Apple TV app was not looked at. No
code from the official app is used or quoted here. Channel counts and guide range were read from Init7's public API on
the same day.

## Gaps

| Feature | Official app | This app | Status |
|---|---|---|---|
| [Subtitles](#subtitles) | Subtitle menu, DVB subtitles only | None | **Open**, worth building with teletext and DVB |
| [Guide range](#guide-range) | As far as Init7's data goes, ~7 days ahead | 6 days ahead (1.7.0: 3) | **Closed** after 1.7.0 |
| [Play/pause key](#play-pause) | Freezes the live picture | Key ignored | Low value |
| [Past programmes](#past-programmes) | Can be browsed, ~8 days back | 6 days back (1.7.1: ~30 min) | **Closed** after 1.7.1 |
| Menus in German, French and Italian | Yes, plus English | English only | Declined, to keep the app simple |

### Subtitles

The official app lists a stream's subtitle tracks in a menu. Its code handles DVB subtitles and shows no sign of
teletext. Init7's HLS streams [carry neither](API.md#hls-pmt), so its subtitles should only appear with
its multicast setting on.

This app could do better: the LG player shows both types in sync, as long as it gets only one of them. That could cover
all 122 channels that announce subtitles. The findings and the plan are in [Decisions](DECISIONS.md#subtitles). It would
work on multicast only.

### Guide range

Init7's guide data reached ~6.9 days ahead and ~7.8 days back on SRF 1, Das Erste, TF 1 and Rai 1. The official app
keeps loading a channel's programmes until there are no more. This app went 3 days ahead in 1.7.0 and
goes 6 since (`AHEAD_DAYS` in `src/app/js/guide.js`). Not 7: on 24 Dec the data was complete up to ~6.75 days ahead (207
channels), then fell to 8 channels at 7 days, so the last page would be almost empty.

### <a name="play-pause"></a>Play/pause key

On a remote with this key, the official app freezes the live picture and continues on the next press. There is no rewind
or seeking on live TV, so it is not timeshift.

### Past programmes

The official app's programme list also scrolls back, but choosing a programme there does nothing (see
[Replay](#replay)). After 1.7.1, this app goes 6 days back (`PAST_DAYS` in `src/app/js/epg.js`) and shows the
programme's full details.

## <a name="replay"></a>Not a gap: replay

**Init7 shut replay down on 30 November 2023**
([announcement](https://www.init7.net/de/support/faq/replay-abschaltung)), and with it pause, seek and restart of a
programme. It names the GT12 copyright tariff and technical hurdles
[as the reasons](https://www.init7.net/de/support/faq/wieso-hat-tv7-kein-replay-tv) and offers Zattoo instead.

What was checked on 24 Dec 2026 fits that: the official app 1.2.5 still contains replay code, but its access check
always answers no; no channel in the API has `has_replay` set; and `replay/` answered HTTP 410 with an empty playlist
for an SRF 1 programme. Some older texts still offer replay, such as the Play Store description and Init7's FAQ on
activating it.

## Where this app is ahead

| Feature | This app | Official app |
|---|---|---|
| Channels | 242, including 140 multicast-only | 102, only those in the channel API |
| Full HD | 1080p HEVC for 7 SRG channels | The regular 720p versions |
| Programme guide | Grid of all channels with filters, Now, 20:15, −1 / +1 day and live picture | One channel's programmes at a time |
| Programme details | Also cast, episode, country, categories and age rating | Title, subtitle, time and description |
| Channel list | What's on now with progress, language filters | Logo and name, favourites first |
| Channel numbers | Any number | 1 – 9, for the first nine channels |
| Switching channels | All channels or favourites only, previous channel | All channels |
| Audio track | Remembered per channel | Reset on every channel change |
| Stream info | Codec, resolution, bitrate, retries | Hidden debug text |
| Tracking | None | Matomo analytics |

Both apps have favourites, an audio track menu, a multicast setting that is off by default, and start with the last
channel.
