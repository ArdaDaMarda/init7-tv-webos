// Channel list overlay with filter tabs: all, favourites and language groups (M3U group-title).
import { actions } from './actions.js';
import { CHANNEL_TABS, channels, filterChannels } from './channels.js';
import { epg } from './epg.js';
import { player } from './player.js';
import { settings } from './settings.js';
import { KEY as K, esc, logoHtml, progress } from './util.js';

const root = document.getElementById('chlist');
const ROW_H = 92;
const PAGE = 7;
const BUFFER = 3;
const HIDE_MS = 60000; // the list closes after this long without a key or the pointer
const VALID_TABS = new Set(CHANNEL_TABS.map((t) => t.key));

let tab = 'all';
let items = [];
let focus = 0;
let focusedEl = null;
let timer = 0;
const rendered = new Map(); // index -> row DOM element (only the visible window + buffer)

root.innerHTML = `
  <div class="cl-head">
    <div class="cl-tabs">
      ${CHANNEL_TABS.map((t) => `<span class="cl-tab" data-tab="${t.key}">${t.label}</span>`).join('')}
    </div>
    <span class="cl-pos"></span>
  </div>
  <div class="cl-view"><div class="cl-items"></div></div>
  <div class="hints">
    <span><i class="key">OK</i>Watch</span>
    <span><i class="key">Hold OK</i>★</span>
    <span><i class="key">CH ∧∨</i>Page</span>
    <span><i class="key">◀▶</i>Filter</span>
    <span><i class="key">BACK</i>Close</span>
  </div>`;
const view = root.querySelector('.cl-view');
const list = root.querySelector('.cl-items');
const posEl = root.querySelector('.cl-pos');

// Pure windowing math: keeps `focus` centred in the viewport and renders only [start, end).
export function visibleWindow(total, idx, visibleRows, buffer = BUFFER) {
  if (total <= 0) return { top: 0, start: 0, end: 0 };
  const rows = Math.max(1, visibleRows);
  const maxTop = Math.max(0, total - rows);
  const top = Math.max(0, Math.min(maxTop, idx - Math.floor(rows / 2)));
  return { top, start: Math.max(0, top - buffer), end: Math.min(total, top + rows + buffer) };
}

function updatePos() {
  posEl.textContent = items.length ? `${focus + 1} / ${items.length}` : '';
}

function makeRow(i) {
  const c = items[i];
  const current = player.current();
  const { now } = epg.nowNext(c.id);
  const el = document.createElement('div');
  el.className = 'cl-row' + (i === focus ? ' focus' : '') + (current && current.id === c.id ? ' playing' : '');
  el.dataset.i = String(i);
  el.style.top = i * ROW_H + 'px';
  el.innerHTML = `
    <span class="cl-num">${c.num}</span>
    ${logoHtml(c)}
    <span class="cl-text">
      <span class="cl-name">${esc(c.name)}${channels.isFav(c.id) ? ' <span class="fav">★</span>' : ''}</span>
      <span class="cl-now">${now ? esc(now.title) : '&nbsp;'}</span>
      ${now ? `<span class="progress"><span style="width:${progress(now).toFixed(1)}%"></span></span>` : ''}
    </span>`;
  return el;
}

function syncWindow() {
  const visibleRows = Math.max(1, Math.floor((view.clientHeight || PAGE * ROW_H) / ROW_H));
  const { top, start, end } = visibleWindow(items.length, focus, visibleRows);
  for (const [idx, el] of rendered) {
    if (idx < start || idx >= end) {
      list.removeChild(el);
      rendered.delete(idx);
    }
  }
  for (let i = start; i < end; i++) {
    if (!rendered.has(i)) {
      const el = makeRow(i);
      rendered.set(i, el);
      list.appendChild(el);
    }
  }
  if (focusedEl && Number(focusedEl.dataset.i) !== focus) focusedEl.classList.remove('focus');
  focusedEl = rendered.get(focus) || null;
  if (focusedEl) focusedEl.classList.add('focus');
  list.style.transform = 'translateY(' + -top * ROW_H + 'px)';
  updatePos();
}

function render() {
  root.querySelectorAll('.cl-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  rendered.clear();
  focusedEl = null;
  if (!items.length) {
    list.innerHTML =
      '<div class="cl-empty">' +
      (tab === 'fav' ? 'No favourites yet.<br>Hold OK on a channel to add it.' : 'No channels here.') +
      '</div>';
    list.style.height = '';
    list.style.transform = '';
    updatePos();
    return;
  }
  list.innerHTML = '';
  list.style.height = items.length * ROW_H + 'px';
  syncWindow();
}

function setFocus(i) {
  if (!items.length) return;
  focus = (i + items.length) % items.length;
  syncWindow();
}

function setTab(t, persist = true) {
  tab = VALID_TABS.has(t) ? t : 'all';
  if (persist) settings.set('chlistTab', tab);
  items = filterChannels(tab);
  const current = player.current();
  const i = current ? items.findIndex((c) => c.id === current.id) : -1;
  focus = Math.max(0, i);
  render();
}

function hide() {
  clearTimeout(timer);
  root.classList.add('hidden');
}

function armTimer() {
  clearTimeout(timer);
  timer = setTimeout(hide, HIDE_MS);
}

function choose(i) {
  const ch = items[i];
  if (!ch) return;
  hide();
  actions.tune(ch, { favMode: tab === 'fav' });
}

function toggleFav() {
  armTimer(); // holding OK doesn't come through onKey
  const ch = items[focus];
  if (!ch) return;
  const added = channels.toggleFav(ch.id);
  actions.toast((added ? 'Added to' : 'Removed from') + ' favourites: ' + ch.name);
  if (tab === 'fav') {
    items = channels.favourites();
    focus = Math.min(focus, Math.max(0, items.length - 1));
    render();
    return;
  }
  // Other tabs keep their rows: only the star of the focused row changes.
  const el = rendered.get(focus);
  const nameEl = el && el.querySelector('.cl-name');
  if (nameEl) nameEl.innerHTML = esc(ch.name) + (added ? ' <span class="fav">★</span>' : '');
  else render();
}

// Magic Remote pointer support.
root.addEventListener('mousemove', armTimer);
list.addEventListener('mousemove', (e) => {
  const row = e.target.closest('.cl-row');
  if (row && Number(row.dataset.i) !== focus) setFocus(Number(row.dataset.i));
});
list.addEventListener('click', (e) => {
  const row = e.target.closest('.cl-row');
  if (row) choose(Number(row.dataset.i));
});
root.querySelector('.cl-tabs').addEventListener('click', (e) => {
  const t = e.target.closest('.cl-tab');
  if (t) setTab(t.dataset.tab);
});

const visible = () => !root.classList.contains('hidden');

export const chlist = {
  visible,
  show(favMode) {
    root.classList.remove('hidden');
    if (favMode && channels.favourites().length) setTab('fav', false);
    else setTab(settings.get('chlistTab', 'all'), false);
    armTimer();
  },
  hide,
  toggleFav,
  refresh() {
    if (visible()) {
      items = filterChannels(tab);
      focus = Math.min(focus, Math.max(0, items.length - 1));
      render();
    }
  },
  onKey(k) {
    armTimer();
    switch (k) {
      case K.UP:
        setFocus(focus - 1);
        break;
      case K.DOWN:
        setFocus(focus + 1);
        break;
      case K.CH_UP:
        setFocus(Math.max(0, focus - PAGE));
        break;
      case K.CH_DOWN:
        setFocus(Math.min(items.length - 1, focus + PAGE));
        break;
      case K.LEFT:
      case K.RIGHT: {
        const i = CHANNEL_TABS.findIndex((x) => x.key === tab) + (k === K.RIGHT ? 1 : -1);
        setTab(CHANNEL_TABS[(i + CHANNEL_TABS.length) % CHANNEL_TABS.length].key);
        break;
      }
      case K.OK:
        choose(focus);
        break;
      case K.RED:
        toggleFav();
        break;
      case K.BACK:
        hide();
        break;
      default:
        return false;
    }
    return true;
  },
};
