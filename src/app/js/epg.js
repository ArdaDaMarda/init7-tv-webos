// Programme guide store. Loads the whole lineup in 6-hour blocks on demand.
import { api } from './api.js';
import { idFromSrc } from './channels.js';
import { parseEpisode } from './details.js';

const BLOCK = 6 * 3600000;
export const PAST_DAYS = 6; // how far back the guide can scroll; Init7's data starts ~7.5 days ago
// Half a day more than the guide shows: a finished block isn't loaded again, so nothing in reach may be dropped.
const KEEP_PAST = (PAST_DAYS + 0.5) * 24 * 3600000;

const REFRESH = 3 * 3600000; // schedules change: reload a block after this long, until it was loaded after its end
const REFRESH_RETRY = 5 * 60000;
// Wait after a failed first load. Without it the open guide would ask again at once, as it redraws on every failure.
// Shorter than start()'s 10 s retry (main.js), which should find the block loadable again.
const LOAD_RETRY = 5000;

// `load(from, to)` resolves to raw API programme objects; `clock` returns the time. Both injectable for tests.
export function createEpgStore(load, clock = Date.now) {
  const byChannel = new Map(); // channel id -> programmes sorted by start
  const byId = new Map(); // programme id -> programme, to update in place and drop duplicates across blocks
  const blocks = new Map(); // block start -> { loading, loaded, due } (loaded = has data, due = when to load it again)
  const listeners = new Set();

  function parse(it) {
    return {
      id: it.pk,
      chId: idFromSrc(it.channel.src),
      start: Date.parse(it.timeslot.lower),
      stop: Date.parse(it.timeslot.upper),
      title: it.title || '',
      sub: it.sub_title || '',
      desc: it.desc || '',
      cats: it.categories || [],
      country: it.country || '',
      episode: parseEpisode(it.episode_num),
      age: it.rating_system === 'age' ? Number(it.rating) || 0 : 0,
      credits: it.credits && it.credits.length ? it.credits : null,
    };
  }

  function remove(p) {
    byId.delete(p.id);
    const arr = byChannel.get(p.chId);
    const i = arr ? arr.indexOf(p) : -1;
    if (i >= 0) arr.splice(i, 1);
  }

  // Stores the result of load(from, to). Programmes the store has for that range which the API no
  // longer returns were cancelled or rescheduled, so they are dropped.
  function add(items, from, to) {
    const touched = new Set();
    const fresh = new Set();
    for (const it of items) {
      if (!it.channel || typeof it.channel !== 'object') continue;
      fresh.add(it.pk);
      const p = parse(it);
      const old = byId.get(p.id);
      if (old && old.chId === p.chId) {
        Object.assign(old, p);
        touched.add(byChannel.get(p.chId));
        continue;
      }
      if (old) remove(old);
      let arr = byChannel.get(p.chId);
      if (!arr) byChannel.set(p.chId, (arr = []));
      arr.push(p);
      byId.set(p.id, p);
      touched.add(arr);
    }
    for (const p of [...byId.values()]) {
      if (p.stop >= from && p.start <= to && !fresh.has(p.id)) remove(p);
    }
    touched.forEach((arr) => arr.sort((x, y) => x.start - y.start));
  }

  function prune(now = clock()) {
    const cutoff = now - KEEP_PAST;
    for (const p of [...byId.values()]) if (p.stop < cutoff) remove(p);
    for (const blockStart of [...blocks.keys()]) if (blockStart + BLOCK < cutoff) blocks.delete(blockStart);
  }

  function ensure(from, to) {
    const jobs = [];
    const now = clock();
    for (let b = Math.floor(from / BLOCK) * BLOCK; b < to; b += BLOCK) {
      let block = blocks.get(b);
      if (block && (block.loading || now < block.due)) continue;
      if (!block) blocks.set(b, (block = { loading: false, loaded: false, due: 0 }));
      block.loading = true;
      const entry = block;
      jobs.push(
        load(b, b + BLOCK).then(
          (items) => {
            add(items, b, b + BLOCK);
            entry.loading = false;
            entry.loaded = true;
            // Final once loaded after its end; loaded earlier, it may still hold an outdated schedule.
            entry.due = clock() > b + BLOCK ? Infinity : clock() + REFRESH;
            listeners.forEach((fn) => fn());
          },
          (e) => {
            entry.loading = false;
            // The next ensure() after the wait loads it again. A failed refresh keeps the old data meanwhile.
            entry.due = clock() + (entry.loaded ? REFRESH_RETRY : LOAD_RETRY);
            if (!entry.loaded) listeners.forEach((fn) => fn());
            console.warn('[init7tv] EPG block failed', new Date(b).toISOString(), e);
          },
        ),
      );
    }
    return Promise.all(jobs);
  }

  function loading(from = clock(), to = from + 1) {
    for (let b = Math.floor(from / BLOCK) * BLOCK; b < to; b += BLOCK) {
      const block = blocks.get(b);
      if (block && block.loading && !block.loaded) return true;
    }
    return false;
  }

  const list = (id) => byChannel.get(id) || [];

  // Both stop at the first programme past the window: the lists are sorted by start.
  function at(id, t) {
    for (const p of list(id)) {
      if (p.start > t) break;
      if (t < p.stop) return p;
    }
    return null;
  }

  function range(id, from, to) {
    const out = [];
    for (const p of list(id)) {
      if (p.start >= to) break;
      if (p.stop > from) out.push(p);
    }
    return out;
  }

  return {
    ensure,
    prune,
    loading,
    onChange: (fn) => listeners.add(fn),
    at,
    range,
    nowNext(id, t = clock()) {
      const arr = list(id);
      const i = arr.findIndex((p) => p.stop > t);
      if (i < 0) return {};
      return arr[i].start <= t ? { now: arr[i], next: arr[i + 1] } : { now: null, next: arr[i] };
    },
  };
}

export const epg = createEpgStore((from, to) => api.epg(from, to));
