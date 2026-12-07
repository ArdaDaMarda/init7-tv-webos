// Audio track descriptions. webOS only reports a language code per track and Init7's HLS drops the
// broadcasters' descriptors, so the relay reads them from the channel's multicast PMT (/info/<group>).
import { relay } from './relay.js';
import { isSpecialLanguage, langName } from './util.js';

const TTL = 30 * 60000;
const HLS_INFO_TTL = 5 * 60000; // shorter TTL for HLS-only fallback so multicast labels appear once IGMP works
const FAIL_TTL = 2 * 60000; // avoid repeated timeouts when neither multicast nor HLS /info answers
const cache = new Map(); // channel id -> { info: { audio, video, source } | null, time }
const ttlOf = (hit) => (!hit.info ? FAIL_TTL : hit.info.source === 'hls' ? HLS_INFO_TTL : TTL);

// Video and audio stream descriptions for a channel from the relay's PMT lookup (/info/<group>),
// falling back to an HLS Range probe when multicast is unreachable. Returns null on failure.
export async function fetchPmtInfo(channelId, hlsUrl) {
  const hit = cache.get(channelId);
  if (hit && Date.now() - hit.time < ttlOf(hit)) return hit.info;
  await relay.ready();
  const r = await fetch(relay.infoUrl(channelId, hlsUrl));
  const data = await r.json();
  const info =
    data && (data.audio || data.video)
      ? { audio: data.audio || null, video: data.video || null, source: data.source || 'mc' }
      : null;
  cache.set(channelId, { info, time: Date.now() });
  return info;
}

export const cachedPmtInfo = (channelId) => {
  const hit = cache.get(channelId);
  return hit && hit.info && Date.now() - hit.time < ttlOf(hit) ? hit.info : null;
};

// Audio track info for a channel from the relay, or null.
export async function fetchTrackInfo(channelId) {
  const info = await fetchPmtInfo(channelId);
  return info ? info.audio : null;
}

export const cachedTrackInfo = (channelId) => {
  const info = cachedPmtInfo(channelId);
  return info ? info.audio : null;
};

const sameLang = (a, b) => {
  if (!a || !b || isSpecialLanguage(a) || isSpecialLanguage(b)) return true;
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la === lb || langName(la) === langName(lb)) return true;
  return (la.length === 2 || lb.length === 2) && la.slice(0, 2) === lb.slice(0, 2);
};

// The multicast description only applies if it lines up with what the player reports
// (HLS is a remux of the multicast stream; same tracks in the same order expected).
export function matchesPlayer(info, playerLangs) {
  return !!info && info.length === playerLangs.length && info.every((t, i) => sameLang(t.lang, playerLangs[i]));
}

const PURPOSE = {
  description: 'Audio description',
  clear: 'Clean audio',
  'spoken-subtitles': 'Spoken subtitles',
  'music-effects': 'Music & effects',
};

function codecLabel(t) {
  const multi = t.channels === '5.1' ? ' 5.1' : '';
  if (t.codec === 'AC-3') return 'Dolby Digital' + multi;
  if (t.codec === 'E-AC-3') return 'Dolby Digital Plus' + multi;
  return t.codec || '';
}

// { name, purpose, codec } for display; `info` may be missing (then only the language is known).
// The name prefers a real language code from either source; special codes are shown only if
// nothing better is known.
export function trackLabel(playerLang, info) {
  const pmtLang = info && info.lang;
  const lang = [pmtLang, playerLang].find((c) => c && !isSpecialLanguage(c)) || pmtLang || playerLang;
  const name = langName(lang);
  const rawPurpose = (info && PURPOSE[info.purpose]) || '';
  return {
    name,
    purpose: rawPurpose === name ? '' : rawPurpose,
    codec: info ? codecLabel(info) : '',
  };
}

export const labelText = (l) => [l.name, l.purpose].filter(Boolean).join(' · ');
