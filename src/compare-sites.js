// Two recordings side by side: what one page reads, asks for, stores and runs that the other does not. The same site on two days, or two sites.
import { callsOf } from './counts.js';
import { md5 } from './digests.js';
import { choosePages } from './pages-of.js';
import { fromPage } from './untrusted.js';

const NOISE = new Set(['Timing', 'Packing', 'Page events', 'Movement and input']); // Their values differ on every visit
const FEW = 3; // Different values that are remembered of one reading

const add = (map, key, make) => {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
};
const placeOf = (url) => {
  const u = URL.parse(url);
  return u?.host ? `${u.host}${u.pathname}` : String(url).split(/[?#]/)[0].slice(0, 200);
};

function sideOf(opened, page) {
  const { chosen, items } = choosePages(opened, page);
  const [readings, requests, stores, scripts] = [new Map(), new Map(), new Map(), new Map()];
  for (const i of items) {
    if (i.kind === 'take') {
      const r = add(readings, i.name, () => ({
        count: 0,
        group: i.group,
        values: new Set(),
        event: opened.eventOf(i),
      }));
      r.count += callsOf(i);
      if (i.value !== undefined && r.values.size <= FEW) r.values.add(String(i.value));
    } else if (i.kind === 'send') {
      const r = add(requests, `${i.method ?? 'GET'} ${placeOf(i.url)}`, () => ({
        count: 0,
        sent: 0,
        event: opened.eventOf(i),
      }));
      r.count++;
      r.sent += i.sent ?? 0;
    } else if (i.kind === 'store' && i.name)
      add(stores, i.name, () => ({ count: 0, event: opened.eventOf(i) })).count++;
  }
  const ids = new Set(chosen.map((p) => p.id));
  for (const s of opened.session.scripts) {
    if (!ids.has(s.page) || s.world || typeof s.source !== 'string' || !/^https?:/.test(s.url ?? '')) continue;
    s.digest ??= md5(new TextEncoder().encode(s.source)).slice(0, 12);
    scripts.set(placeOf(s.url), { digest: s.digest, size: s.source.length, script: opened.scriptOf(s).script });
  }
  const sum = (map, of) => [...map.values()].reduce((n, r) => n + of(r), 0);
  return {
    readings,
    requests,
    stores,
    scripts,
    about: {
      recording: opened.name,
      sites: chosen.map((p) => fromPage('page', { url: p.url })).slice(0, 5),
      totals: {
        reads: sum(readings, (r) => r.count),
        requests: sum(requests, (r) => r.count),
        sent: sum(requests, (r) => r.sent),
        stores: stores.size,
        scripts: scripts.size,
      },
    },
  };
}

function lists(a, b, limit, show) {
  const only = (x, y) => {
    const rows = [...x].filter(([name]) => !y.has(name));
    return { total: rows.length, items: rows.slice(0, limit).map(([name, r]) => show(name, r)) };
  };
  return { only_in_a: only(a, b), only_in_b: only(b, a), in_both: [...a.keys()].filter((k) => b.has(k)).length };
}

// Readings that both have, with no value in common. A value that changes by itself says nothing here.
function otherValues(a, b, limit) {
  const rows = [...a].filter(([name, r]) => {
    const other = b.get(name);
    return (
      other &&
      !NOISE.has(r.group) &&
      r.values.size &&
      r.values.size <= FEW &&
      other.values.size &&
      other.values.size <= FEW &&
      ![...r.values].some((v) => other.values.has(v))
    );
  });
  const short = (set) => [...set][0].slice(0, 120);
  return {
    total: rows.length,
    items: rows
      .slice(0, limit)
      .map(([name, r]) => ({
        api: name,
        data: fromPage('value', { values: [short(r.values), short(b.get(name).values)] }),
        events: [r.event, b.get(name).event],
      })),
  };
}

export function compareSites(first, second, { page_a: pageA, page_b: pageB, limit = 25 }) {
  const [a, b] = [sideOf(first, pageA), sideOf(second, pageB)];
  const digests = new Map([...b.scripts].map(([name, s]) => [s.digest, name]));
  const changed = [...a.scripts].filter(([name, s]) => b.scripts.has(name) && b.scripts.get(name).digest !== s.digest);
  const moved = [...a.scripts].filter(([name, s]) => !b.scripts.has(name) && digests.has(s.digest));
  return {
    a: a.about,
    b: b.about,
    reads: {
      ...lists(a.readings, b.readings, limit, (name, r) => ({
        api: name,
        group: r.group,
        count: r.count,
        event: r.event,
      })),
      other_values: otherValues(a.readings, b.readings, limit),
    },
    requests: lists(a.requests, b.requests, limit, (name, r) => ({
      data: fromPage('request', { name }),
      count: r.count,
      sent: r.sent,
      event: r.event,
    })),
    stores: lists(a.stores, b.stores, limit, (name, r) => ({
      data: fromPage('value', { name }),
      count: r.count,
      event: r.event,
    })),
    scripts: {
      ...lists(a.scripts, b.scripts, limit, (name, s) => ({
        data: fromPage('script', { name }),
        size: s.size,
        script: s.script,
      })),
      changed: {
        total: changed.length,
        items: changed
          .slice(0, limit)
          .map(([name, s]) => ({
            data: fromPage('script', { name }),
            a: s.script,
            b: b.scripts.get(name).script,
            sizes: [s.size, b.scripts.get(name).size],
          })),
      },
      same_code_elsewhere: {
        total: moved.length,
        items: moved
          .slice(0, limit)
          .map(([name, s]) => ({
            data: fromPage('script', { values: [name, digests.get(s.digest)] }),
            script: s.script,
          })),
      },
    },
    note: 'Event and script numbers belong to the recording they came from. A page that was open longer or was clicked does more, so compare what is there, not only how much.',
  };
}
