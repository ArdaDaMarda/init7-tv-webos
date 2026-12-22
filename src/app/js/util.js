// Remote key codes and small helpers.

export const KEY = {
  LEFT: 37,
  UP: 38,
  RIGHT: 39,
  DOWN: 40,
  OK: 13,
  BACK: 461,
  CH_UP: 33,
  CH_DOWN: 34,
  RED: 403,
  GREEN: 404,
  YELLOW: 405,
  BLUE: 406,
  INFO: 457,
  GUIDE: 458,
};

// PC keyboard equivalents, handy when debugging in a desktop browser.
export const KEY_ALIASES = { 27: 461, 8: 461, 71: 458, 73: 457, 82: 403, 65: 404, 66: 406 };

export function esc(s) {
  return String(s == null ? '' : s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

export function hhmm(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// "Tue 22.12.": English like the rest of the app, with the Swiss date order.
export function day(ms) {
  const d = new Date(ms);
  return `${WEEKDAYS[d.getDay()]} ${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;
}

export function progress(p, t = Date.now()) {
  return Math.max(0, Math.min(100, ((t - p.start) / (p.stop - p.start)) * 100));
}

// DVB/ISO 639 audio language codes as they appear in Init7 streams.
const LANG_NAMES = {
  de: 'Deutsch',
  deu: 'Deutsch',
  ger: 'Deutsch',
  en: 'English',
  eng: 'English',
  fr: 'Français',
  fra: 'Français',
  fre: 'Français',
  it: 'Italiano',
  ita: 'Italiano',
  rm: 'Rumantsch',
  roh: 'Rumantsch',
  mul: 'Multilingual',
  qaa: 'Original audio',
  qad: 'Audio description',
  nar: 'Audio description',
  es: 'Español',
  spa: 'Español',
  pt: 'Português',
  por: 'Português',
  tr: 'Türkçe',
  tur: 'Türkçe',
  nl: 'Nederlands',
  nld: 'Nederlands',
  dut: 'Nederlands',
  pl: 'Polski',
  pol: 'Polski',
};

// Unknown codes are shown as-is (upper case), e.g. "MIS".
export function langName(code) {
  return LANG_NAMES[String(code || '').toLowerCase()] || (code ? String(code).toUpperCase() : 'Unknown');
}

// Codes that don't name a real language: miscellaneous, multiple, undetermined, no linguistic content,
// audio description and the ISO 639 local-use range qaa-qtz (e.g. "qks" for clear speech).
export const isSpecialLanguage = (code) => /^(mis|mul|und|zxx|nar|q[a-t][a-z])$/i.test(code || '');

// Short 2-4 character monogram shown when a channel logo is missing or fails to load.
export function channelAbbr(name) {
  const words = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return 'TV';
  if (words.length > 1 && /^(das|die|der|the|la|le|les)$/i.test(words[0])) words.shift();
  const first = words[0].replace(/[^a-z0-9]/gi, '');
  const last = words.length > 1 ? words[words.length - 1] : '';
  if (first && first.length <= 3 && /^\d{1,2}$/.test(last)) return (first + last).slice(0, 4).toUpperCase();
  return (first || words[0]).slice(0, 4).toUpperCase();
}

export function logoHtml(ch, tag = 'span') {
  const has = !!(ch && ch.logo);
  const img = has ? `<img src="${esc(ch.logo)}" alt="">` : '';
  return `<${tag} class="logo${has ? '' : ' fallback'}">${img}<span class="logo-abbr">${esc(channelAbbr(ch && ch.name))}</span></${tag}>`;
}
