// Audio track descriptions. webOS only reports a language code per track, so the relay reads them from
// the PMT of the transport that plays: the multicast PMT (/info/<group>) or, for HLS delivery, the newest
// HLS segment (/hlsinfo). HLS drops the broadcasters' purpose descriptors (audio description, clean audio).
import { relay } from './relay.js';
import { isSpecialLanguage, langName } from './util.js';

const TTL = 30 * 60000;
const FAIL_TTL = 2 * 60000; // avoid repeated timeouts when /info does not answer
const cache = new Map(); // "<channel id>|hls" or "<channel id>|mc" -> { info: { audio, video, source } | null, time }
const pending = new Map(); // same keys -> request in flight, shared by concurrent callers
const keyOf = (channelId, hlsUrl) => channelId + (hlsUrl ? '|hls' : '|mc');
const fresh = (hit) => !!hit && Date.now() - hit.time < (hit.info ? TTL : FAIL_TTL);

// Video and audio stream descriptions for a channel: from its HLS playlist when `hlsUrl` is given,
// otherwise from multicast. The two sources are cached apart and never mixed. Returns null on failure.
export function fetchPmtInfo(channelId, hlsUrl) {
  const key = keyOf(channelId, hlsUrl);
  const hit = cache.get(key);
  if (fresh(hit)) return Promise.resolve(hit.info);
  if (!pending.has(key)) {
    const p = relay
      .ready()
      .then(() => fetch(hlsUrl ? relay.hlsInfoUrl(hlsUrl) : relay.infoUrl(channelId)))
      .then((r) => r.json())
      .then((data) => {
        const info =
          data && (data.audio || data.video)
            ? { audio: data.audio || null, video: data.video || null, source: data.source || 'mc' }
            : null;
        cache.set(key, { info, time: Date.now() });
        return info;
      });
    const done = () => pending.delete(key);
    p.then(done, done);
    pending.set(key, p);
  }
  return pending.get(key);
}

export const cachedPmtInfo = (channelId, hlsUrl) => {
  const hit = cache.get(keyOf(channelId, hlsUrl));
  return fresh(hit) && hit.info ? hit.info : null;
};

// Whether two codes can name the same track's language; special codes match any.
export const sameLang = (a, b) => {
  if (!a || !b || isSpecialLanguage(a) || isSpecialLanguage(b)) return true;
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la === lb || langName(la) === langName(lb)) return true;
  return (la.length === 2 || lb.length === 2) && la.slice(0, 2) === lb.slice(0, 2);
};

// The PMT description only applies if it lines up with what the player reports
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
