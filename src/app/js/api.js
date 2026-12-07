// Init7 TV7 REST API (the endpoints the official Android TV app uses).
// Access is granted by the client's Init7 IP address; no login is involved.
import { API_BASE, FHD_HLS_URL, FHD_MC_URL, M3U_URL } from './config.js';

// A request that never answers would otherwise hang for good (and with it the guide block it loads).
const TIMEOUT_MS = 15000;

// fetch with a time limit that also covers reading the body; `read` turns the response into the result.
async function request(url, options, read) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { ...options, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await read(r);
  } finally {
    clearTimeout(timer);
  }
}

async function withRetries(fn, retries = 2) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= retries) throw e;
      await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
    }
  }
}

const getText = (url, retries = 2) => withRetries(() => request(url, {}, (r) => r.text()), retries);

const getJson = (url, retries = 2) =>
  withRetries(() => request(url, { headers: { Accept: 'application/json' } }, (r) => r.json()), retries);

// Django REST pagination: the first page reports the total count, the rest is fetched in parallel.
async function getAll(path, params, pageSize) {
  const url = (offset) => API_BASE + path + '?' + new URLSearchParams({ ...params, limit: pageSize, offset });
  const first = await getJson(url(0));
  const offsets = [];
  for (let o = pageSize; o < first.count; o += pageSize) offsets.push(o);
  const rest = await Promise.all(offsets.map((o) => getJson(url(o))));
  return first.results.concat(...rest.map((p) => p.results));
}

const iso = (ms) => new Date(ms).toISOString();

export const api = {
  allowed: () => getJson(API_BASE + 'v4/allowed/'),
  // Channels Init7 offers as HLS (102); the full lineup comes from the M3U.
  channels: (lang) => getAll('tvchannel/', { lang_order: lang }, 200),
  // All programmes overlapping [from, to] across every channel.
  epg: (from, to) => getAll('epg/', { stop__gte: iso(from), start__lte: iso(to) }, 500),
  // Complete lineup incl. multicast-only channels, in Init7's channel order.
  m3u: () => getText(M3U_URL),
  // Full HD versions of the SRG channels: { mc, hls } M3U texts, '' for a list that failed to load.
  fhd: () =>
    Promise.all(
      [FHD_MC_URL, FHD_HLS_URL].map((url) =>
        getText(url).catch((e) => {
          console.warn('[init7tv] FHD list not available: ' + url, e);
          return '';
        }),
      ),
    ).then(([mc, hls]) => ({ mc, hls })),
};
