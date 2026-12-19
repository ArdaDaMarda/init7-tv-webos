// App entry-point state transitions: number entry, hold-OK cancellation, resume after auth failure,
// and Full HD multicast stream updates.
import assert from 'node:assert/strict';
import { test } from 'node:test';

function makeEl() {
  const classes = new Set(['hidden']);
  const listeners = new Map();
  const children = new Map();
  const childNodes = [];
  let html = '';
  const el = {
    firstChild: null,
    childNodes,
    audioTracks: [],
    currentTime: 0,
    clientHeight: 644,
    textContent: '',
    get innerHTML() {
      return html;
    },
    set innerHTML(v) {
      html = String(v);
      childNodes.length = 0;
      el.firstChild = null;
    },
    style: {},
    dataset: {},
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c) => classes.has(c),
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit(type, ev = {}) {
      for (const fn of listeners.get(type) || []) fn({ preventDefault() {}, ...ev });
    },
    querySelector(sel) {
      if (!children.has(sel)) children.set(sel, makeEl());
      return children.get(sel);
    },
    querySelectorAll: () => [],
    appendChild(child) {
      childNodes.push(child);
      el.firstChild = childNodes[0] || null;
    },
    removeChild(child) {
      const i = childNodes.indexOf(child);
      if (i >= 0) childNodes.splice(i, 1);
      el.firstChild = childNodes[0] || null;
    },
    removeAttribute() {},
    pause() {},
    load() {},
    play: () => Promise.resolve(),
  };
  return el;
}

const byId = new Map();
const getEl = (id) => {
  if (!byId.has(id)) byId.set(id, makeEl());
  return byId.get(id);
};
const docListeners = new Map();
const winListeners = new Map();
const storage = new Map();

globalThis.window = globalThis;
globalThis.window.close = () => {};
globalThis.window.addEventListener = (type, fn) => {
  if (!winListeners.has(type)) winListeners.set(type, []);
  winListeners.get(type).push(fn);
};
globalThis.window.emit = (type, ev = {}) => {
  for (const fn of winListeners.get(type) || []) fn(ev);
};
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
};
const doc = {
  hidden: false,
  body: makeEl(),
  getElementById: getEl,
  createElement: () => makeEl(),
  addEventListener(type, fn) {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(fn);
  },
  emit(type, ev = {}) {
    for (const fn of docListeners.get(type) || []) fn({ preventDefault() {}, ...ev });
  },
};
globalThis.document = doc;

const M3U = `#EXTM3U
#EXTINF:0 tvg-logo="" tvg-name="SRF1.ch" group-title="de", SRF 1
udp://@233.50.230.80:5000
#EXTINF:0 tvg-logo="" tvg-name="ZDFneo" group-title="de", ZDFneo
udp://@233.50.230.26:5000
`;
const FHD_MC = `#EXTM3U
#EXTINF:0 tvg-logo="" "tvg-name="SRF1.ch" group-title="de", SRF 1 FHD
udp://@233.50.230.1:5000
`;

// Pre-seed a cached lineup where SRF 1 has no FHD stream yet; start() will fetch the FHD list.
storage.set(
  'init7tv.settings',
  JSON.stringify({
    lastChannel: '233.50.230.80:5000',
    lineup: [
      { num: 1, id: '233.50.230.80:5000', name: 'SRF 1', logo: '', group: 'de', hls: null },
      { num: 2, id: '233.50.230.26:5000', name: 'ZDFneo', logo: '', group: 'de', hls: null },
    ],
  }),
);

let allowedResponse = { allowed: false, ip: '203.0.113.1' };
const fetchLog = [];
let epgGates = [];
globalThis.fetch = async (url) => {
  const s = String(url);
  fetchLog.push(s);
  if (s.includes('v4/allowed/')) return { ok: true, json: async () => allowedResponse };
  if (s.includes('tvchannel/')) return { ok: true, json: async () => ({ count: 0, results: [] }) };
  if (s.includes('epg/')) {
    if (epgGates.length) await epgGates.shift();
    return { ok: true, json: async () => ({ count: 0, results: [] }) };
  }
  if (s.includes('tvchannels.m3u')) return { ok: true, text: async () => M3U };
  if (s.includes('srg-fhd-mc.m3u')) return { ok: true, text: async () => FHD_MC };
  if (s.includes('srg-fhd-hls.m3u')) return { ok: true, text: async () => '' };
  return { ok: true, json: async () => ({ audio: null }), text: async () => '' };
};

const flush = () => new Promise((r) => setImmediate(r));

test('main.js: auth retry, two-stage EPG, FHD re-tune, input cancellation, and background pause', async (t) => {
  // Half an hour into a 6-hour EPG block, where a look back of 1 h would reach into the previous one.
  const now = Date.UTC(2026, 11, 13, 12, 30);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
  // Hold the first EPG block fetch so we can verify the second block isn't requested until the first finishes.
  let releaseFirstEpg;
  epgGates.push(new Promise((r) => (releaseFirstEpg = r)));

  await import('../src/app/js/main.js');
  await flush();
  await flush();
  assert.equal(
    fetchLog.filter((u) => u.includes('epg/')).length,
    1,
    'only the current EPG block is fetched before it resolves',
  );
  releaseFirstEpg();
  await flush();
  await flush();
  await flush();
  assert.ok(
    fetchLog.filter((u) => u.includes('epg/')).length >= 2,
    'adjacent EPG block is prefetched after the current block',
  );
  const blockStarts = fetchLog
    .filter((u) => u.includes('epg/'))
    .map((u) => new URL(u).searchParams.get('stop__gte').slice(11, 16));
  assert.deepEqual([...new Set(blockStarts)], ['12:00', '18:00'], 'no block that is entirely in the past');

  // 0. Initial auth was denied: player stopped, banner hidden, status shown; pressing OK retries and recovers.
  const statusEl = getEl('status');
  const bannerEl = getEl('banner');
  assert.equal(globalThis.App.player.current(), null);
  assert.equal(bannerEl.classList.contains('hidden'), true);
  assert.equal(statusEl.classList.contains('hidden'), false);
  assert.match(statusEl.textContent, /not authorised/);
  // Resuming while authDenied retries (still denied), without flashing the stale cached banner.
  doc.hidden = true;
  doc.emit('visibilitychange');
  doc.hidden = false;
  doc.emit('visibilitychange');
  await flush();
  await flush();
  assert.equal(bannerEl.classList.contains('hidden'), true);

  // While authDenied, LEFT/RIGHT must not open empty guide or options overlays over the error status.
  doc.emit('keydown', { keyCode: 37, key: 'ArrowLeft' });
  doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' });
  assert.equal(getEl('guide').classList.contains('hidden'), true);
  assert.equal(getEl('menu').classList.contains('hidden'), true);

  // Now connection is authorised: browser 'online' event triggers immediate retry, hides status, and tunes with FHD stream.
  allowedResponse = { allowed: true, ip: '203.0.113.1' };
  globalThis.window.emit('online');
  await flush();
  await flush();
  await flush();
  assert.equal(statusEl.classList.contains('hidden'), true);

  // 1. Fresh lineup added `stream` (FHD multicast) to SRF 1 -> start() tuned to the fresh object.
  assert.equal(globalThis.App.player.current().id, '233.50.230.80:5000');
  assert.equal(globalThis.App.player.current().stream, '233.50.230.1:5000');

  // 2. Number entry: press '1' (waits 1500 ms because 10..12 exist), then press BACK -> cancels number entry.
  const many = Array.from({ length: 12 }, (_, i) => ({
    num: i + 1,
    id: `233.50.230.${i + 1}:5000`,
    name: `Ch ${i + 1}`,
    logo: '',
    group: 'de',
    hls: null,
  }));
  globalThis.App.channels.set(many);
  globalThis.App.tune(many[0]);
  assert.equal(globalThis.App.player.current().id, many[0].id);

  const numEl = getEl('numentry');
  const toastEl = getEl('toast');
  toastEl.classList.add('hidden');
  doc.emit('keydown', { keyCode: 49, key: '1' }); // digit 1
  assert.equal(numEl.classList.contains('hidden'), false);
  doc.emit('keydown', { keyCode: 461, key: 'Back' }); // BACK
  assert.equal(numEl.classList.contains('hidden'), true);
  assert.equal(toastEl.classList.contains('hidden'), true); // did not arm exit toast
  globalThis.App.tune(many[1]);
  t.mock.timers.tick(2000);
  assert.equal(globalThis.App.player.current().id, many[1].id); // stale timer did not tune back to ch 1

  // Press '1' then open menu (RIGHT = 39) -> cancels number entry so it does not tune after 1500 ms.
  doc.emit('keydown', { keyCode: 49, key: '1' });
  assert.equal(numEl.classList.contains('hidden'), false);
  doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' });
  assert.equal(numEl.classList.contains('hidden'), true);
  assert.equal(getEl('menu').classList.contains('hidden'), false);
  t.mock.timers.tick(2000);
  assert.equal(globalThis.App.player.current().id, many[1].id);
  doc.emit('keydown', { keyCode: 461, key: 'Back' }); // close menu

  // 3. Hold OK in channel list, then press BACK before 700 ms -> hold timer cancelled, favourite NOT toggled.
  doc.emit('keydown', { keyCode: 13, key: 'Enter' }); // open chlist
  doc.emit('keyup', { keyCode: 13, key: 'Enter' });
  assert.equal(getEl('chlist').classList.contains('hidden'), false);
  doc.emit('keydown', { keyCode: 13, key: 'Enter' }); // begin hold
  doc.emit('keydown', { keyCode: 461, key: 'Back' }); // close chlist before hold fires
  assert.equal(getEl('chlist').classList.contains('hidden'), true);
  t.mock.timers.tick(1000);
  assert.equal(globalThis.App.channels.favourites().length, 0);

  // 4. After player.stop() + banner.hide(), resuming from background does not show the stale banner.
  globalThis.App.player.stop();
  bannerEl.classList.add('hidden');
  doc.hidden = true;
  doc.emit('visibilitychange');
  // 5. While hidden for 7 hours, housekeeping must not fetch lineup or EPG.
  const countWhileHidden = fetchLog.length;
  t.mock.timers.tick(7 * 3600000);
  await flush();
  assert.equal(fetchLog.length, countWhileHidden, 'no background fetches while hidden');

  // Resuming from background after 7 hours triggers housekeeping (lineup + EPG refresh) without flashing stale banner.
  doc.hidden = false;
  doc.emit('visibilitychange');
  await flush();
  await flush();
  assert.equal(bannerEl.classList.contains('hidden'), true);
  assert.ok(fetchLog.length > countWhileHidden, 'resuming triggers stale EPG/lineup refresh');

  // 6. Previous channel recall: '0' recalls previous channel when numBuf is empty, while '1'+'0' tunes to ch 10.
  const fifty = Array.from({ length: 50 }, (_, i) => ({
    num: i + 1,
    id: `233.50.231.${i + 1}:5000`,
    name: `Ch ${i + 1}`,
    logo: i === 0 ? '' : 'https://logos/ch.png',
    group: i % 2 === 0 ? 'de' : 'fr',
    hls: null,
    fhd: i === 0,
  }));
  globalThis.App.channels.set(fifty);
  globalThis.App.tune(fifty[0]);
  globalThis.App.tune(fifty[2]);
  assert.equal(globalThis.App.player.current().id, fifty[2].id);
  doc.emit('keydown', { keyCode: 48, key: '0' }); // recalls ch 1
  assert.equal(globalThis.App.player.current().id, fifty[0].id);
  doc.emit('keydown', { keyCode: 48, key: '0' }); // toggles back to ch 3
  assert.equal(globalThis.App.player.current().id, fifty[2].id);

  // Typing '1' then '0' enters channel 10 (does not recall previous).
  doc.emit('keydown', { keyCode: 49, key: '1' });
  doc.emit('keydown', { keyCode: 48, key: '0' });
  assert.equal(globalThis.App.player.current().id, fifty[9].id);

  // 7. Virtualized channel list: renders bounded rows (< 20 out of 50) and remembers last filter tab.
  const { visibleWindow } = await import('../src/app/js/chlist.js');
  assert.deepEqual(visibleWindow(0, 0, 7, 3), { top: 0, start: 0, end: 0 });
  assert.deepEqual(visibleWindow(50, 25, 7, 3), { top: 22, start: 19, end: 32 });
  assert.deepEqual(visibleWindow(50, 0, 7, 3), { top: 0, start: 0, end: 10 });
  assert.deepEqual(visibleWindow(50, 49, 7, 3), { top: 43, start: 40, end: 50 });

  doc.emit('keydown', { keyCode: 13, key: 'Enter' }); // open chlist
  doc.emit('keyup', { keyCode: 13, key: 'Enter' });
  const listEl = getEl('chlist').querySelector('.cl-items');
  assert.ok(listEl.childNodes.length > 0 && listEl.childNodes.length <= 15, 'virtualized row count');
  // Switch tab to DE (All -> ★ -> DE = 2 RIGHT presses), close and reopen -> remembers DE.
  doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' });
  doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' });
  assert.equal(globalThis.App.settings.get('chlistTab'), 'de');
  doc.emit('keydown', { keyCode: 461, key: 'Back' });
  doc.emit('keydown', { keyCode: 13, key: 'Enter' });
  doc.emit('keyup', { keyCode: 13, key: 'Enter' });
  assert.equal(getEl('chlist').querySelector('.cl-pos').textContent, '1 / 25');
  doc.emit('keydown', { keyCode: 461, key: 'Back' });

  // 8. Guide MR25 toolbar + BACK-to-Now + past/future programmeNotice.
  const { programmeNotice } = await import('../src/app/js/guide.js');
  assert.equal(programmeNotice({ title: 'Live', start: 1000, stop: 5000 }, 2000), null);
  assert.match(programmeNotice({ title: 'Old', start: 1000, stop: 2000 }, 3000), /ended at/);
  assert.match(programmeNotice({ title: 'Later', start: 6000, stop: 8000 }, 3000), /starts/);

  globalThis.App.tune(fifty[0]); // row 0 in All
  doc.emit('keydown', { keyCode: 37, key: 'ArrowLeft' }); // open guide
  assert.equal(getEl('guide').classList.contains('hidden'), false);
  // Press UP from row 0 -> enters toolbar; RIGHT x 8 reaches '+1 day' (7 tabs + Now + +1 day).
  doc.emit('keydown', { keyCode: 38, key: 'ArrowUp' });
  for (let i = 0; i < 8; i++) doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' });
  doc.emit('keydown', { keyCode: 13, key: 'Enter' }); // +1 day
  // First BACK returns to Now instead of closing guide; second BACK closes it.
  doc.emit('keydown', { keyCode: 461, key: 'Back' });
  assert.equal(getEl('guide').classList.contains('hidden'), false);
  doc.emit('keydown', { keyCode: 461, key: 'Back' });
  assert.equal(getEl('guide').classList.contains('hidden'), true);

  // 9. Banner resolution badges (from actual videoHeight) + favMode ★ List badge + broken-logo fallback + reconnect message.
  const { codecBadge, resolutionBadge } = await import('../src/app/js/banner.js');
  // One tier scale: S = FHD, HEVC; A = HD, H.264; B = SD, MPEG-2.
  assert.deepEqual(codecBadge('H.264'), { label: 'H.264', cls: 'tier-a' });
  assert.deepEqual(codecBadge('HEVC'), { label: 'HEVC', cls: 'tier-s' });
  assert.deepEqual(codecBadge('MPEG-2'), { label: 'MPEG-2', cls: 'tier-b' });
  assert.equal(codecBadge('VC-1'), null);
  assert.equal(codecBadge(null), null);
  assert.deepEqual(resolutionBadge(0), null);
  assert.deepEqual(resolutionBadge(576), { label: 'SD', cls: 'tier-b' });
  assert.deepEqual(resolutionBadge(720), { label: 'HD', cls: 'tier-a' });
  assert.deepEqual(resolutionBadge(1080), { label: 'FHD', cls: 'tier-s' });
  assert.deepEqual(resolutionBadge(2160), { label: '4K', cls: 'tier-s' });

  const videoEl = getEl('video');
  globalThis.App.tune(fifty[0]);
  videoEl.videoWidth = 1920;
  videoEl.videoHeight = 1080;
  videoEl.emit('loadedmetadata');
  assert.match(bannerEl.innerHTML, /b-badge tier-s">FHD/);
  videoEl.videoWidth = 720;
  videoEl.videoHeight = 576;
  videoEl.emit('loadedmetadata');
  assert.match(bannerEl.innerHTML, /b-badge tier-b">SD/);
  assert.doesNotMatch(bannerEl.innerHTML, /b-badge audio/); // no audio-track badge
  assert.doesNotMatch(bannerEl.innerHTML, /b-badge favmode/);
  assert.match(bannerEl.innerHTML, /logo fallback/);
  globalThis.App.channels.toggleFav(fifty[0].id);
  globalThis.App.tune(fifty[0], { favMode: true });
  assert.match(bannerEl.innerHTML, /b-badge favmode/);
  globalThis.App.channels.toggleFav(fifty[0].id); // removing last favourite clears ★ List mode
  globalThis.App.tune(fifty[0]);
  assert.doesNotMatch(bannerEl.innerHTML, /b-badge favmode/);
  const logoWrap = makeEl();
  logoWrap.classList.add('logo');
  doc.emit('error', { target: { tagName: 'IMG', parentElement: logoWrap } });
  assert.equal(logoWrap.classList.contains('fallback'), true);

  const reconnectEl = getEl('reconnect');
  videoEl.emit('error');
  assert.equal(reconnectEl.classList.contains('hidden'), true, '1st retry stays quiet');
  t.mock.timers.tick(1000);
  videoEl.emit('error');
  assert.equal(reconnectEl.classList.contains('hidden'), false, '2nd retry shows Reconnecting');
  assert.match(reconnectEl.textContent, /Reconnecting… \(attempt 2\)/);
  // The hint stays over a first frame (`playing`) and goes once the clock moves.
  t.mock.timers.tick(2000);
  videoEl.emit('playing');
  assert.equal(reconnectEl.classList.contains('hidden'), false, 'hint stays at the first frame');
  videoEl.currentTime += 1;
  videoEl.emit('timeupdate');
  assert.equal(reconnectEl.classList.contains('hidden'), true, 'hint goes once the clock runs');
  videoEl.emit('error');
  t.mock.timers.tick(1000);
  videoEl.emit('error');
  assert.equal(reconnectEl.classList.contains('hidden'), false);
  globalThis.App.tune(fifty[1]);
  assert.equal(reconnectEl.classList.contains('hidden'), true, 'tuning clears Reconnecting');

  // 10. Options menu shows Previous and Stream info (and no Settings submenu); returning keeps focus; clicking video closes it.
  doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' }); // open options menu
  assert.match(getEl('menu').innerHTML, /Previous:/);
  assert.match(getEl('menu').innerHTML, /Stream info/);
  assert.doesNotMatch(getEl('menu').innerHTML, /Settings/);
  // Press UP once to wrap to last item ('Stream info'), then OK to enter Stream info panel.
  doc.emit('keydown', { keyCode: 38, key: 'ArrowUp' });
  doc.emit('keydown', { keyCode: 13, key: 'Enter' });
  assert.equal(getEl('menu').classList.contains('info'), true);
  assert.match(
    getEl('menu').innerHTML,
    new RegExp(`Stream info · ${fifty[1].num} · `),
    'heading with the channel number',
  );
  assert.doesNotMatch(getEl('menu').innerHTML, /Measured/); // needs the relay: not on desktop
  assert.doesNotMatch(getEl('menu').innerHTML, /Retries/); // no row while nothing was retried
  doc.emit('keydown', { keyCode: 461, key: 'Back' }); // back to main menu (keeps focus on Stream info)
  assert.equal(getEl('menu').classList.contains('info'), false);
  videoEl.emit('error'); // a silent first retry
  doc.emit('keydown', { keyCode: 13, key: 'Enter' }); // pressing OK re-enters Stream info
  assert.equal(getEl('menu').classList.contains('info'), true);
  assert.match(getEl('menu').innerHTML, /Retries[\s\S]*1 · last: playback error, 0 s ago/);
  t.mock.timers.tick(60000); // Stream info stays open well past the main menu's 15 s
  assert.equal(getEl('menu').classList.contains('hidden'), false);
  t.mock.timers.tick(239000); // ... until 5 min after the last key
  assert.equal(getEl('menu').classList.contains('hidden'), false);
  t.mock.timers.tick(1000);
  assert.equal(getEl('menu').classList.contains('hidden'), true, 'Stream info closes after 5 min');
  doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' }); // reopen the menu: it opens on the main page
  assert.equal(getEl('menu').classList.contains('info'), false);
  doc.emit('keydown', { keyCode: 38, key: 'ArrowUp' }); // the main menu closes 15 s after the last key
  t.mock.timers.tick(14000);
  assert.equal(getEl('menu').classList.contains('hidden'), false);
  t.mock.timers.tick(1000);
  assert.equal(getEl('menu').classList.contains('hidden'), true);
  doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' }); // open options menu
  doc.hidden = true; // going to the background closes it
  doc.emit('visibilitychange');
  assert.equal(getEl('menu').classList.contains('hidden'), true);
  doc.hidden = false;
  doc.emit('visibilitychange');
  doc.emit('keydown', { keyCode: 39, key: 'ArrowRight' }); // open options menu
  assert.equal(getEl('menu').classList.contains('hidden'), false);
  videoEl.emit('click'); // clicking live video closes open menu
  assert.equal(getEl('menu').classList.contains('hidden'), true);

  // 11. Guide favMode transitions: opening in favMode doesn't lock savedTab to ★, and tuning from All clears favMode.
  globalThis.App.channels.toggleFav(fifty[0].id);
  globalThis.App.tune(fifty[0], { favMode: true });
  doc.emit('keydown', { keyCode: 37, key: 'ArrowLeft' }); // opens guide on ★
  // Enter toolbar (UP at row 0), move LEFT from ★ to All, press OK to switch to All, then OK to tune ch 1.
  doc.emit('keydown', { keyCode: 38, key: 'ArrowUp' });
  doc.emit('keydown', { keyCode: 37, key: 'ArrowLeft' });
  doc.emit('keydown', { keyCode: 13, key: 'Enter' });
  doc.emit('keydown', { keyCode: 13, key: 'Enter' });
  assert.doesNotMatch(bannerEl.innerHTML, /b-badge favmode/, 'tuning from All in guide exits favMode');
  globalThis.App.channels.toggleFav(fifty[0].id); // clean up favourite
});
