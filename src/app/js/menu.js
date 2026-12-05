// Options menu for live TV (the LG AI Magic Remote has no colour or INFO keys).
// Includes audio track selection, previous channel, stream info and lightweight settings.
import { actions } from './actions.js';
import { banner } from './banner.js';
import { channels } from './channels.js';
import { APP_VERSION, DEFAULT_LANG_ORDER } from './config.js';
import { player } from './player.js';
import { settings } from './settings.js';
import { labelText } from './tracks.js';
import { KEY as K, esc, langName } from './util.js';

const root = document.getElementById('menu');
const AUDIO_PREFS = [
  { code: '', label: 'Channel default' },
  { code: 'de', label: 'Deutsch' },
  { code: 'fr', label: 'Français' },
  { code: 'it', label: 'Italiano' },
  { code: 'en', label: 'English' },
];
const LANG_ORDERS = ['de', 'fr', 'it'];
const VIA_LABELS = {
  hls: 'HLS',
  'relay-hls': 'HLS (relay audio)',
  relay: 'Multicast (relay)',
};

let mode = 'main'; // 'main' | 'audio' | 'settings' | 'info'
let items = [];
let focus = 0;
let timer = 0;

function currentAudioPrefIndex() {
  const saved = settings.get('audioLang', '');
  if (!saved) return 0;
  const target = langName(saved);
  const idx = AUDIO_PREFS.findIndex((p) => p.code && langName(p.code) === target);
  return idx >= 0 ? idx : 0;
}

function mainItems() {
  const ch = player.current();
  const a = player.audioInfo();
  const fav = ch && channels.isFav(ch.id);
  const prev = actions.previousChannel();
  const list = [
    {
      html: `Audio: ${a ? esc(labelText(a.label)) : '–'}${a && a.total > 1 ? ` <span class="m-sub">(${a.index}/${a.total})</span>` : ''} <span class="m-more">›</span>`,
      act() {
        if (!a || a.total < 2) {
          actions.toast('No other audio tracks');
          return;
        }
        setMode('audio');
      },
    },
    {
      html: fav ? '★ Remove from favourites' : '☆ Add to favourites',
      act() {
        if (ch) channels.toggleFav(ch.id);
      },
    },
  ];
  if (prev && (!ch || prev.id !== ch.id)) {
    list.push({
      html: `Previous: <span class="m-sub">${prev.num} ·</span> ${esc(prev.name)}`,
      close: true,
      act: () => actions.tunePrevious(),
    });
  }
  list.push(
    { html: 'Programme details', close: true, act: () => banner.show(ch, { expanded: true }) },
    { html: 'TV guide', close: true, act: () => actions.openGuide() },
    {
      html: 'Reload stream',
      close: true,
      act() {
        player.reload();
        actions.toast('Reloading stream…');
      },
    },
    { html: 'Stream info <span class="m-more">›</span>', act: () => setMode('info') },
    { html: 'Settings <span class="m-more">›</span>', act: () => setMode('settings') },
  );
  return list;
}

function audioItems() {
  return player.audioTracks().map((t) => ({
    html: `<span class="m-check">${t.current ? '✓' : ''}</span>
      <span class="m-name">${esc(t.label.name)}</span>
      ${t.label.purpose ? `<span class="m-purpose">${esc(t.label.purpose)}</span>` : ''}
      <span class="m-codec">${esc(t.label.codec)}</span>`,
    close: true,
    act() {
      if (t.current) return;
      player.selectAudio(t.index);
      actions.toast('Audio: ' + labelText(t.label));
    },
  }));
}

function settingsItems() {
  const prefIdx = currentAudioPrefIndex();
  const savedLang = settings.get('audioLang', '');
  const audioLabel = prefIdx > 0 ? AUDIO_PREFS[prefIdx].label : savedLang ? langName(savedLang) : AUDIO_PREFS[0].label;
  const order = settings.get('langOrder', DEFAULT_LANG_ORDER);
  return [
    {
      html: `<span>Preferred audio</span><span class="m-val">${esc(audioLabel)} ▸</span>`,
      act() {
        const next = AUDIO_PREFS[(currentAudioPrefIndex() + 1) % AUDIO_PREFS.length];
        settings.set('audioLang', next.code);
        player.applyPreferredAudio();
        actions.toast('Preferred audio: ' + next.label);
      },
    },
    {
      html: `<span>Channel order</span><span class="m-val">${esc(String(order).toUpperCase())} ▸</span>`,
      act() {
        const i = LANG_ORDERS.indexOf(order);
        const next = LANG_ORDERS[(i + 1) % LANG_ORDERS.length];
        settings.set('langOrder', next);
        actions.toast(`Channel order: ${next.toUpperCase()} — updating…`);
        actions.reloadLineup();
      },
    },
  ];
}

function infoRows() {
  const info = player.streamInfo();
  if (!info) return [['Status', 'No active stream']];
  const videoRes =
    info.width && info.height
      ? `${info.width}×${info.height}${info.fhd ? ' (Full HD)' : ''}`
      : info.fhd
        ? 'Full HD (1080p)'
        : '–';
  const rows = [
    ['Delivery', VIA_LABELS[info.via] || info.via],
    ['Video', videoRes],
    ['Audio', info.audio || '–'],
    ['Last start', info.runningMs !== null ? `${(info.runningMs / 1000).toFixed(2)} s` : '–'],
    ['Stream', info.stream],
    ['App', `v${APP_VERSION}`],
  ];
  return rows;
}

function buildItems(m) {
  if (m === 'audio') return audioItems();
  if (m === 'settings') return settingsItems();
  if (m === 'info') return [];
  return mainItems();
}

function setMode(m) {
  mode = m;
  items = buildItems(m);
  focus =
    m === 'audio'
      ? Math.max(
          0,
          player.audioTracks().findIndex((t) => t.current),
        )
      : 0;
  render();
}

function render() {
  items = buildItems(mode);
  if (items.length) focus = Math.min(focus, items.length - 1);
  const ch = player.current();
  const heads = {
    audio: 'Audio track',
    settings: 'Settings',
    info: ch ? `Stream info · ${esc(ch.name)}` : 'Stream info',
    main: ch ? `${ch.num} · ${esc(ch.name)}` : 'Options',
  };
  root.classList.toggle('audio', mode === 'audio');
  root.classList.toggle('settings', mode === 'settings');
  root.classList.toggle('info', mode === 'info');
  const body =
    mode === 'info'
      ? infoRows()
          .map(
            ([k, v]) =>
              `<div class="m-info-row"><span class="m-info-k">${esc(k)}</span><span class="m-info-v">${esc(v)}</span></div>`,
          )
          .join('')
      : items
          .map((it, i) => `<div class="m-item${i === focus ? ' focus' : ''}" data-i="${i}">${it.html}</div>`)
          .join('');
  root.innerHTML = `
    <div class="m-head">${heads[mode]}</div>
    ${body}
    <div class="hints">
      ${mode === 'info' ? '' : `<span><i class="key">OK</i>${mode === 'settings' ? 'Change' : 'Select'}</span>`}
      <span><i class="key">BACK</i>${mode === 'main' ? 'Close' : 'Back'}</span>
    </div>`;
}

function hide() {
  clearTimeout(timer);
  root.classList.add('hidden');
}

function armTimer() {
  clearTimeout(timer);
  timer = setTimeout(hide, 15000);
}

function activate(i) {
  const it = items[i];
  if (!it) return;
  if (it.close) hide();
  it.act();
  if (!it.close && !root.classList.contains('hidden')) {
    render();
    banner.refresh();
  }
}

root.addEventListener('mousemove', (e) => {
  const el = e.target.closest('.m-item');
  if (el && Number(el.dataset.i) !== focus) {
    focus = Number(el.dataset.i);
    render();
  }
  armTimer();
});
root.addEventListener('click', (e) => {
  const el = e.target.closest('.m-item');
  if (el) activate(Number(el.dataset.i));
});

const visible = () => !root.classList.contains('hidden');

export const menu = {
  visible,
  show() {
    banner.hide();
    setMode('main');
    root.classList.remove('hidden');
    armTimer();
  },
  hide,
  // Track descriptions arrived after the menu opened.
  refresh() {
    if (visible()) render();
  },
  onKey(k) {
    armTimer();
    switch (k) {
      case K.UP:
        if (items.length) {
          focus = (focus + items.length - 1) % items.length;
          render();
        }
        break;
      case K.DOWN:
        if (items.length) {
          focus = (focus + 1) % items.length;
          render();
        }
        break;
      case K.OK:
      case K.RIGHT:
        if (items.length) activate(focus);
        break;
      case K.LEFT:
      case K.BACK:
        if (mode !== 'main') setMode('main');
        else hide();
        break;
      default:
        return false;
    }
    return true;
  },
};
