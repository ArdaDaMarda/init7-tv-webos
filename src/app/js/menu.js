// Options menu for live TV (the LG AI Magic Remote has no colour or INFO keys).
// Includes audio track selection, previous channel, the delivery preference and stream info.
import { actions } from './actions.js';
import { banner } from './banner.js';
import { channels } from './channels.js';
import { APP_VERSION } from './config.js';
import { player } from './player.js';
import { frameText, rateText, videoText } from './measure-text.js';
import { labelText } from './tracks.js';
import { KEY as K, esc } from './util.js';

const root = document.getElementById('menu');
const VIA_LABELS = {
  hls: 'HLS',
  'relay-hls': 'HLS (relay audio)',
  relay: 'Multicast',
};

const RETRY_REASONS = {
  error: 'playback error',
  ended: 'stream ended',
  stalled: 'stalled',
  'relay unavailable': 'relay not running',
};

// "3 · last: stalled, 2 min ago" for the stream info; the row is shown only after a retry.
function retrySummary(info) {
  const s = Math.max(0, Math.round((Date.now() - info.lastRetry.time) / 1000));
  const ago = s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
  const reason = RETRY_REASONS[info.lastRetry.reason] || info.lastRetry.reason;
  return `${info.retries} · last: ${reason}, ${ago}`;
}

let mode = 'main'; // 'main' | 'audio' | 'info'
let items = [];
let focus = 0;
let mainFocus = 0;
let timer = 0;

// Stream info's measured values, read by the relay from the stream: the video's size, scan and frame rate
// ("1920×1080i50") and, on multicast, its bitrate in the Video row, the playing track's audio frame header in the
// "Measured" row. Measured on opening the page and then every MEASURE_MS on multicast (a live bitrate), every
// HLS_MEASURE_MS on HLS: each HLS answer costs a playlist request to Init7 and carries no bitrate.
const MEASURE_MS = 1000;
const HLS_MEASURE_MS = 5000;
const HIDE_MS = 15000; // the menu closes after this long without a key
const INFO_HIDE_MS = 5 * 60000; // Stream info, to be watched: long, but not a panel left on screen for hours
let measured = null; // { video, rate, audio } texts of the last answer, null while the first one is pending
let measureTimer = 0;
let measureRun = 0; // answers of an earlier run (page closed or reopened) are ignored

function startMeasure() {
  stopMeasure();
  measured = null;
  if (!player.canMeasure()) return;
  const run = measureRun;
  const step = () => {
    player.measure().then(
      (m) =>
        done({
          video: videoText(m.video),
          rate: rateText(m.videoKbps),
          audio: m.audio ? frameText(m.audio) : 'no audio frame found',
        }),
      () => done({ video: '', rate: '', audio: '–' }),
    );
  };
  const done = (texts) => {
    if (run !== measureRun) return;
    measured = texts;
    if (mode === 'info' && visible()) render();
    const info = player.streamInfo();
    measureTimer = setTimeout(step, info && info.via === 'relay' ? MEASURE_MS : HLS_MEASURE_MS);
  };
  step();
}

function stopMeasure() {
  measureRun++;
  clearTimeout(measureTimer);
  measureTimer = 0;
}

function mainItems() {
  const ch = player.current();
  const a = player.audioInfo();
  const fav = ch && channels.isFav(ch.id);
  const prev = actions.previousChannel();
  const list = [
    {
      html: `Audio: ${a ? esc(a.label.name) : '–'}${a && a.total > 1 ? ` <span class="m-sub">(${a.index}/${a.total})</span>` : ''} <span class="m-more">›</span>`,
      opens: true,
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
  );
  // Delivery preference: only on the TV, where the relay can play multicast.
  if (window.PalmServiceBridge) {
    const on = player.preferMulticast();
    list.push({
      html: `Prefer multicast: <span class="m-sub">${on ? 'On' : 'Off'}</span>`,
      act() {
        player.setPreferMulticast(!on);
        actions.toast(on ? 'HLS where available' : 'Multicast for all channels');
      },
    });
  }
  list.push(
    {
      html: 'Reload stream',
      close: true,
      act() {
        player.reload();
        actions.toast('Reloading stream…');
      },
    },
    { html: 'Stream info <span class="m-more">›</span>', opens: true, act: () => setMode('info') },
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

function infoRows() {
  const info = player.streamInfo();
  if (!info) return [['Status', 'No active stream']];
  const res = info.width && info.height ? `${info.width}×${info.height}` : '';
  // The stream's own size with scan and rate once measured; until then (and on desktop) the decoder's size.
  const size = (measured && measured.video) || res;
  const videoVal = [size, info.videoCodec, measured && measured.rate].filter(Boolean).join(' · ') || '–';
  const rows = [
    ['Delivery', VIA_LABELS[info.via] || info.via],
    ['Video', videoVal],
    ['Audio', info.audio || '–'],
    ...(player.canMeasure() ? [['Measured', measured === null ? 'measuring…' : measured.audio]] : []),
    ['Last start', info.runningMs !== null ? `${(info.runningMs / 1000).toFixed(2)} s` : '–'],
    // Only after a retry: the first one is silent on screen, so this is where it shows.
    ...(info.retries && info.lastRetry ? [['Retries', retrySummary(info)]] : []),
    ['Stream', info.stream],
    ['App', `v${APP_VERSION}`],
  ];
  return rows;
}

function buildItems(m) {
  if (m === 'audio') return audioItems();
  if (m === 'info') return [];
  return mainItems();
}

function setMode(m, keepMainFocus = false) {
  if (mode === 'main' && m !== 'main') mainFocus = focus;
  mode = m;
  armTimer();
  if (m === 'info') startMeasure();
  else stopMeasure();
  items = buildItems(m);
  focus =
    m === 'audio'
      ? Math.max(
          0,
          player.audioTracks().findIndex((t) => t.current),
        )
      : m === 'main' && keepMainFocus
        ? Math.min(mainFocus, Math.max(0, items.length - 1))
        : 0;
  render();
}

function render() {
  items = buildItems(mode);
  if (items.length) focus = Math.min(focus, items.length - 1);
  const ch = player.current();
  const heads = {
    audio: 'Audio track',
    info: ch ? `Stream info · ${ch.num} · ${esc(ch.name)}` : 'Stream info',
    main: ch ? `${ch.num} · ${esc(ch.name)}` : 'Options',
  };
  root.classList.toggle('audio', mode === 'audio');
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
      ${mode === 'info' ? '' : '<span><i class="key">OK</i>Select</span>'}
      <span><i class="key">BACK</i>${mode === 'main' ? 'Close' : 'Back'}</span>
    </div>`;
}

// Up/down and the pointer move only the focus mark; render() builds the page.
function syncFocus() {
  const els = root.querySelectorAll('.m-item');
  if (!els.length) {
    render();
    return;
  }
  for (let i = 0; i < els.length; i++) {
    els[i].classList.toggle('focus', Number(els[i].dataset.i) === focus);
  }
}

function hide() {
  clearTimeout(timer);
  stopMeasure();
  root.classList.add('hidden');
}

// Stream info updates itself and is there to be watched, so it closes only after INFO_HIDE_MS without a key.
function armTimer() {
  clearTimeout(timer);
  timer = setTimeout(hide, mode === 'info' ? INFO_HIDE_MS : HIDE_MS);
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
    syncFocus();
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
    mainFocus = 0;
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
          syncFocus();
        }
        break;
      case K.DOWN:
        if (items.length) {
          focus = (focus + 1) % items.length;
          syncFocus();
        }
        break;
      case K.OK:
        activate(focus);
        break;
      // Only into a submenu (›): one ▶ too many must not reload the stream or change the delivery.
      case K.RIGHT:
        if (items[focus] && items[focus].opens) activate(focus);
        break;
      case K.LEFT:
      case K.BACK:
        if (mode !== 'main') setMode('main', true);
        else hide();
        break;
      default:
        return false;
    }
    return true;
  },
};
