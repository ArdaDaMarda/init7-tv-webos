// Channel info banner: logo, now/next, progress. Expanded mode adds the description.
import { actions } from './actions.js';
import { channels } from './channels.js';
import { creditsText, metaParts } from './details.js';
import { epg } from './epg.js';
import { player } from './player.js';
import { labelText } from './tracks.js';
import { esc, hhmm, isRealLanguage, logoHtml, progress } from './util.js';

const root = document.getElementById('banner');
let channel = null;
let expanded = false;
let timer = 0;

function audioBadge(ch) {
  const cur = player.current();
  if (!cur || cur.id !== ch.id) return '';
  const a = player.audioInfo();
  if (!a || (a.index <= 1 && !a.label.purpose && isRealLanguage(a.lang))) return '';
  return `<span class="b-badge audio">${esc(labelText(a.label))}</span>`;
}

function render() {
  if (!channel) return;
  const { now, next } = epg.nowNext(channel.id);
  const fav = channels.isFav(channel.id) ? '<span class="fav">★</span>' : '';
  const fhd = channel.fhd || channel.stream ? '<span class="b-badge fhd">FHD</span>' : '';
  const audio = audioBadge(channel);
  const favList = actions.isFavMode() ? '<span class="b-badge favmode">★ List</span>' : '';
  const meta = expanded && now ? metaParts(now).join(' · ') : '';
  const credits = expanded && now ? creditsText(now.credits) : '';
  const nowHtml = now
    ? `<div class="b-now">
        <div class="b-time">${hhmm(now.start)} – ${hhmm(now.stop)}</div>
        <div class="b-title">${esc(now.title)}</div>
        ${now.sub ? `<div class="b-sub">${esc(now.sub)}</div>` : ''}
        <div class="progress"><div style="width:${progress(now).toFixed(1)}%"></div></div>
        ${meta ? `<div class="b-meta">${esc(meta)}</div>` : ''}
        ${credits ? `<div class="b-credits">${esc(credits)}</div>` : ''}
        ${expanded && now.desc ? `<div class="b-desc">${esc(now.desc)}</div>` : ''}
      </div>`
    : `<div class="b-now"><div class="b-title dim">${epg.loading() ? 'Loading programme guide…' : 'No programme information'}</div></div>`;

  root.innerHTML = `
    <div class="b-head">
      ${logoHtml(channel, 'div')}
      <div class="b-chan"><span class="b-num">${channel.num}</span><span class="b-name">${esc(channel.name)}</span>${fav}${fhd}${audio}</div>
      ${favList}<div class="b-clock">${hhmm(Date.now())}</div>
    </div>
    ${nowHtml}
    ${next ? `<div class="b-next">Next <b>${hhmm(next.start)}</b> ${esc(next.title)}</div>` : ''}
    <div class="hints">
      <span><i class="key">OK</i>Channels</span>
      <span><i class="key">▲▼</i>Switch</span>
      <span><i class="key">◀</i>TV guide</span>
      <span><i class="key">▶</i>Options</span>
    </div>`;
}

function hide() {
  clearTimeout(timer);
  root.classList.add('hidden');
  expanded = false;
}

function show(ch, opts = {}) {
  channel = ch || channel;
  expanded = !!opts.expanded;
  render();
  root.classList.remove('hidden');
  clearTimeout(timer);
  timer = setTimeout(hide, expanded ? 15000 : 6000);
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
