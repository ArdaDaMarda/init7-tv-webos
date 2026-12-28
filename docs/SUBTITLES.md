# Subtitles on Init7's multicast channels

What the 242 channels send, recorded on a Mac on 25 Dec 2026 between 13:40 and 14:27. This is the broadcast side only,
so it holds for any platform. How the LG player shows subtitles is in [Decisions](DECISIONS.md#subtitles). HLS carries
[no subtitles](API.md#hls-pmt).

| Announced in the PMT | Channels |
|---|---|
| Teletext subtitles only | 68 |
| Both | 18 |
| DVB subtitles only | 36 |
| None | 119 (5 of them send a [hidden page](#hidden)) |
| Not readable (Dubai TV, only tables and filler) | 1 |

## Findings

- **DVB timestamps are fine.** On every channel that sent DVB subtitles they arrive 0.5 – 5.7 s before they are due. A
  delay on screen comes from the player.
- **The DVB page timeout differs by channel:** 65, 30, 10 – 11 or 4 s ([list](#timeouts)). It is not the reason for
  late DVB subtitles on LG: ZDFneo (65 s) is in sync there ([Decisions](DECISIONS.md#subtitles)).
- **13 channels send a teletext subtitle page they don't announce** ([list](#hidden)). With them, 99 channels have
  teletext subtitles.
- **All 13 Rai channels and DOKUSAT stamp teletext with an unrelated clock,** hours away from the picture's. A player
  that trusts these timestamps can't place the subtitles; VLC shows them anyway.
- **Teletext elsewhere arrives just in time,** ~0.02 – 0.5 s before it is due. On Al Jazeera English (2.5 s), TVP
  Polonia (0.9 s), TRT Haber (0.8 s) and TRT Cocuk (0.7 s) it is already past.
- **The two types can disagree** by up to 1.7 s on one channel ([table](#shift)). Which one fits the speech better was
  not measured.
- **The teletext subtitle flag proves nothing by itself:** n-tv sets it on stock prices, RTP Int. on a test page, SR
  on programme hints.
- **Some pages show a notice when there are no subtitles:** Tele Bärn, Tele M1, TVO and Tele 1 say that the current
  programme has none, Rai pages 776 and 778 only name themselves. With subtitles switched on, viewers would see that
  text.

## <a name="timeouts"></a>DVB page timeout

How long a page may stay on screen if nothing replaces it. Most channels also send a clear when a line ends.

- **65 s (clear: 5 s)** (13): ONE, ZDFneo, NITRO, NDR FS NDS, MDR Sachsen, rbb Berlin, hr Fernsehen, SR Fernsehen,
  Radio Bremen TV, TVE Int., Canal 24 Horas, TRT1, TRT Cocuk
- **30 s** (4): BBC Two, BBC News, CBBC, Cbeebies
- **10 – 11 s** (24): TF 1, France 2, France 3, France 5, M6, arte F, W9, TFX, 6ter, BFM TV, France 4, Gulli, Italia
  2, TOPcrime, ITV, Channel 5, ITV 2, ITV 3, ITV 4, E4, Film 4, 5 STAR, 5 USA, More4+1
- **4 s** (1): Duna TV
- **Only clears seen, 10 s** (8): TMC Monte Carlo, RMC Story, Canale5, Rete 4, Italia 1, Focus, La 5, IRIS
- **Nothing seen** (4): ARD alpha, ZDFinfo, TV5MONDE Europe, TVP Info

## <a name="hidden"></a>Teletext subtitle pages that are not announced

Found by reading the pages and checking that they hold dialogue. The PMT lists no subtitle page for these channels:

| Page | Channels | Also DVB |
|---|---|---|
| 150 | ONE, MDR Sachsen, rbb Berlin, hr Fernsehen, SR Fernsehen, Radio Bremen TV | yes |
| 777 | ZDFneo | yes |
| 898 | NITRO | yes |
| 898 | RTL (Schweiz), RTLZWEI (Schweiz), VOX (Schweiz) | no |
| 888 | Sky News, BVN TV | no |

ARD alpha and ZDFinfo showed no subtitles of either type in ~2 min, although the guide marks the programmes as
subtitled. Some channels send more pages than they announce: NDR 151 – 155, Radio Bremen TV 151 – 155, Das Erste 799
(Scandinavian), ITV, ITV 2, ITV 3, ITV 4, Channel 4, E4 and More4+1 887, TVP Polonia 777, Duna TV 111, 444 and 555
(other programmes' subtitles).

## <a name="shift"></a>Same line, both types

Start of a DVB line minus start of the same teletext line. Negative: DVB comes first. "Lines" is how many could be
paired.

| Channel | Teletext page | DVB minus teletext | Lines |
|---|---|---|---|
| ONE | 150 | −1.20 s | 12 of 13 |
| ZDFneo | 777 | +0.28 s | 16 of 16 |
| NITRO | 898 | −0.30 s | 16 of 20 |
| NDR FS NDS | 150 | +1.02 s | 19 of 19 |
| MDR Sachsen | 150 | −0.74 s | 12 of 13 |
| hr Fernsehen | 150 | −0.14 s | 14 of 14 |
| SR Fernsehen | 150 | −1.36 s | 16 of 17 |
| Radio Bremen TV | 150 | +1.66 s | 12 of 12 |
| ITV | 888 | +0.12 s | 13 of 13 |
| Channel 5 | 888 | 0.00 s | 7 of 7 |
| ITV 2 | 888 | +0.08 s | 4 of 4 |
| ITV 3 | 888 | +0.08 s | 4 of 4 |
| ITV 4 | 888 | +0.12 s | 10 of 10 |
| E4 | 888 | +0.04 s | 5 of 6 |
| 5 STAR | 888 | 0.00 s | 4 of 4 |
| BBC News | 888 | −0.11 s | 82 of 82 |
| CBBC | 888 | −0.02 s | 7 of 7 |
| Cbeebies | 888 | −0.13 s | 9 of 9 |
| More4+1 | 888 | +0.04 s | 11 of 12 |
| Duna TV | 333 | 0.00 s | 6 of 7 |

On NDR and Radio Bremen TV the higher pages (152 – 155) start ~0.9 s later than 150 and 151, so there the shift is
+0.2 s and +0.8 s.

## VLC 3.0.24 as a reference

Five recordings were played through VLC on the Mac, with the subtitles drawn into the picture (10 frames/s). VLC's
engine, libVLC, also exists for Android and tvOS, so this is a first hint for those, not a test of them.

- **DVB:** on time, within ~0.1 s of the timestamp (ITV, ZDFneo, France 2, ONE), whatever the page timeout.
- **Teletext:** ~0.7 – 0.8 s after the timestamp (ITV) or arrival (Rai 1). Rai's wrong clock did not stop it.
- **Hidden pages:** did not open from the command line (`--vbi-page`); not tried in VLC's menu.

## Channels with teletext subtitles, by announced page

**Bold**: also sends DVB subtitles. *Italic*: no subtitle line during the recording, so only the announcement is
known.

- 777: *SRF 1*, SRF zwei, SRF info, ZDF, ORF 1, *ORF 2*, 3Sat, *TeleZüri*, *Tele Bärn*, *Telebasel*, *Tele M1*, *Tele
  Top*, *TVO*, *Tele 1*, *TV Südostschweiz*, *Canal B D*, Phoenix, *Disney Channel*, RTS 1, RTS 2, la télé, *léman
  bleu*, RSI LA 1, RSI LA 2, *TeleTicino*, *NOVE*
- 888: Canal B F, *Canal Alpha JU*, *Canal Alpha NE*, *France 24*, BBC One, BBC One HD, **BBC Two**, **ITV**, Channel
  4, **Channel 5**, **ITV 2**, **ITV 3**, **ITV 4**, **E4**, **5 STAR**, **5 USA**, **BBC News**, CNN International,
  *DW Europe*, France 24 E, **CBBC**, **Cbeebies**, **More4+1**, Great! TV
- 777/778: Rai 1, *Rai 2*, Rai 3, *Rai 4*, *Rai 5*, *Rai Premium*, *Rai Movie*, *Rai News 24*, *Rai Sport+*, *Rai
  Gulp*, *Rai yoyo*, *Rai Scuola*, *Rai Storia*
- 150: Das Erste, SWR BW, BR Fernsehen Süd, WDR Fernsehen, **NDR FS NDS**, *tagesschau24*, KiKA, TLC
- 149: SAT.1 (Schweiz), *ProSieben (Schweiz)*, Puls 8, *Kabel Eins (Schweiz)*, *ProSieben MAXX*, *Sixx*
- 778: *Comedy Central*, *MTV*, TVP Polonia
- 888/889: **TVE Int.**, **Canal 24 Horas**
- 150/888: *arte D*
- 892/891: ***TV5MONDE Europe***
- 801: Al Jazeera English
- 333: **Duna TV**

## Channels with DVB subtitles only

ONE, ZDFneo, NITRO, ARD alpha, MDR Sachsen, rbb Berlin, hr Fernsehen, SR Fernsehen, Radio Bremen TV, ZDFinfo, TF 1,
France 2, France 3, France 5, M6, arte F, W9, TMC Monte Carlo, TFX, 6ter, RMC Story, BFM TV, France 4, Gulli, Canale5,
Rete 4, Italia 1, Italia 2, Focus, TOPcrime, La 5, IRIS, Film 4, TVP Info, TRT1, TRT Cocuk.

Ten German ones also carry teletext: ONE, ZDFneo, NITRO, ARD alpha, MDR Sachsen, rbb Berlin, hr Fernsehen, SR
Fernsehen, Radio Bremen TV, ZDFinfo.

## Channels without subtitles

- Teletext, but no subtitle page found: SAT.1 GOLD, RTL up, Servus TV, n-tv, Super RTL (Schweiz), DMAX, DOKUSAT, Kabel
  Eins Doku, Bibel TV, RTP Int., TRT TURK, TRT Haber
- Neither teletext nor DVB subtitles: 3+, 3+ ADRENALIN, 3+ EMOTION, 3+ MOVIES, 3+ SERIES, 3+ CRIME, 3+ FOCUS, SWISS 1,
  Tele Z, TeleBielingue, ShF, Tele D, Kanal 9, euronews D, WELT, meteonews.TV, blue Zoom D, Eurosport 1, SPORT1, Swiss
  Sport TV, 3+ FAMILY, TOGGO plus, STAR TV, ANIXE, N24 Doku, DF1 TV, Tele 5, Sonnenklar TV, auftanken.TV, K-TV, Die
  Neue Zeit TV, Deluxe Music, Deluxe Rap, Helvetia One, Just.Fishing, CANAL+ en clair, RTL 9, CARAC 1, CARAC 2, CARAC
  3, Télé Versoix, euronews F, blue Zoom F, TVM3, CARAC 4, CARAC 5, KTO, LA 7, La 7d, TV8, TV2000, Telelombardia,
  euronews I, TGCOM24, Super Tennis, Sportitalia, Boing, Super!, frisbee, K2, Cartoonito, Warner TV, DMAX italia, Real
  Time, Giallo, Deejay TV, RadioItaliaTV, RTL 102.5 TV, Senato TV, QVC, CNBC, Bloomberg TV, TravelXP, Great! Romance,
  Fashion TV, TVR International, Polonia 1, BN, TVCG MNE, TV4E, RTK 1, RTSH 3, RTSH Sat, KANAL 7 AVRUPA, HABERTURK,
  Eurostar, CNN Türk, Euro D, TGRT EU, Beyaz TV, Sterk TV, Kuwait TV, Al Arabiya, Abu Dhabi TV, Al Sharqiya, Saudi 1,
  Jordan TV, Oman TV, Qatar TV, Sharjah TV, Arryadia, 2M Maroc

## Limits

- Samples were short: ~30 – 60 s for most channels, under 15 s for some, on one early afternoon. "Not seen" does not
  mean a channel never sends it.
- Announced types come from `tools/ts-info.py --all` and matched its list of 9 Dec. That script reads the PMT only;
  pages, timeouts and timing were measured with a separate one-off script.
- The Mac was on Wi-Fi: six streams at once were sometimes cut off, two at a time were steady.
