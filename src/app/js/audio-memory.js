// The audio track chosen per channel, kept across restarts: channel id -> { track, lang }. Only channels where the
// user picked another track than the default have an entry. `lang` is the track's code at that time, to notice
// when the channel's track list has changed since.
import { settings } from './settings.js';

const KEY = 'audioTracks';

export function recallTrack(channelId) {
  const entry = settings.get(KEY, {})[channelId];
  return entry && entry.track > 0 ? entry : null;
}

// Track 0 is the channel's default: choosing it removes the entry.
export function rememberTrack(channelId, track, lang) {
  const all = { ...settings.get(KEY, {}) };
  if (track > 0) all[channelId] = { track, lang: lang || '' };
  else delete all[channelId];
  settings.set(KEY, all);
}
