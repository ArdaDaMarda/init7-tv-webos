// Channel info banner: logo, now/next, progress. Expanded mode (Programme details) adds the full
// description.
import { actions } from './actions.js';
import { channels } from './channels.js';
import { epg } from './epg.js';
import { player } from './player.js';
import { detailsHtml, fitDescription } from './programme.js';
import { esc, hhmm, logoHtml, progress } from './util.js';

const root = document.getElementById('banner');
let channel = null;
let expanded = false;
let timer = 0;
const SHOW_MS = 6000;
const EXPANDED_MS = 2 * 60000; // time to read a long description (up to ~430 words)

// Badges share one tier scale, so the colours read like a tier list: S (violet) FHD and HEVC, A (green) HD and
// H.264, B (gray) SD and MPEG-2. 4K is never sent; it would count as S.
export function resolutionBadge(height) {
  if (!height || height <= 0) return null;
  if (height >= 2160) return { label: '4K', cls: 'tier-s' };
  if (height >= 1080) return { label: 'FHD', cls: 'tier-s' };
  if (height >= 720) return { label: 'HD', cls: 'tier-a' };
  return { label: 'SD', cls: 'tier-b' };
}

// The PMT's video stream type, which the decoder needs.
export function codecBadge(codec) {
  if (codec === 'HEVC') return { label: 'HEVC', cls: 'tier-s' };
  if (codec === 'H.264') return { label: 'H.264', cls: 'tier-a' };
  if (codec === 'MPEG-2') return { label: 'MPEG-2', cls: 'tier-b' };
  return null;
}

function videoBadges(ch) {
  const cur = player.current();
  if (!cur || cur.id !== ch.id) return '';
  const info = player.streamInfo();
  if (!info) return '';
  const res = resolutionBadge(info.height);
  const codec = codecBadge(info.videoCodec);
  return [res, codec].map((b) => (b ? `<span class="b-badge ${b.cls}">${b.label}</span>` : '')).join('');
}

function render() {
  if (!channel) return;
  channel = channels.byId(channel.id) || channel; // the lineup's latest entry: number, name and logo can change
  const { now, next } = epg.nowNext(channel.id);
  const fav = channels.isFav(channel.id) ? '<span class="fav">★</span>' : '';
  const video = videoBadges(channel);
  const favList = actions.isFavMode() ? '<span class="b-badge favmode">★ List</span>' : '';
  const nowHtml = now
    ? `<div class="b-now">
        <div class="b-time">${hhmm(now.start)} – ${hhmm(now.stop)}</div>
        <div class="b-title">${esc(now.title)}</div>
        ${now.sub ? `<div class="b-sub">${esc(now.sub)}</div>` : ''}
        <div class="progress"><div style="width:${progress(now).toFixed(1)}%"></div></div>
        ${expanded ? detailsHtml(now) : ''}
      </div>`
    : `<div class="b-now"><div class="b-title dim">${epg.loading() ? 'Loading programme guide…' : 'No programme information'}</div></div>`;

  root.innerHTML = `
    <div class="b-head">
      ${logoHtml(channel, 'div')}
      <div class="b-chan"><span class="b-num">${channel.num}</span><span class="b-name">${esc(channel.name)}</span>${fav}${video}</div>
      ${favList}<div class="b-clock">${hhmm(Date.now())}</div>
    </div>
    ${nowHtml}
    ${next ? `<div class="b-next">Next <b>${hhmm(next.start)}</b> ${esc(next.title)}</div>` : ''}
    <div class="hints">
      <span><i class="key">OK</i>Channels</span>
      <span><i class="key">▲▼</i>Switch</span>
      <span><i class="key">◀</i>TV guide</span>
      <span><i class="key">▶</i>Options</span>
      ${expanded ? '<span><i class="key">BACK</i>Close</span>' : ''}
    </div>`;
  if (expanded) fitDescription(root);
}

function hide() {
  clearTimeout(timer);
  root.classList.add('hidden');
  expanded = false;
}

function show(ch, opts = {}) {
  channel = ch || channel;
  expanded = !!opts.expanded;
  root.classList.remove('hidden'); // first: render() measures the description
  render();
  clearTimeout(timer);
  timer = setTimeout(hide, expanded ? EXPANDED_MS : SHOW_MS);
}

const visible = () => !root.classList.contains('hidden');

export const banner = {
  show,
  hide,
  visible,
  refresh() {
    if (visible()) render();
  },
  toggleDetails() {
    if (visible() && expanded) hide();
    else show(channel, { expanded: true });
  },
};
