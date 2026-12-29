// Two recordings side by side: what one page reads, asks for, stores and runs that the other does not. The same site on two days, or two sites.
import { callsOf } from './counts.js';
import { md5 } from './digests.js';
import { choosePages } from './pages-of.js';
import { wholeOf } from './run-diff.js';
import { fromPage } from './untrusted.js';

const NOISE = new Set(['Timing', 'Packing', 'Page events', 'Movement and input']); // Their values differ on every visit
const FEW = 3; // Different values that are remembered of one question to an API
const QUESTIONS = 500; // Different arguments that are remembered of one API

const add = (map, key, make) => {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
};
const placeOf = (url) => {
  const u = URL.parse(url);
  return u?.host ? `${u.host}${u.pathname}` : String(url).split(/[?#]/)[0].slice(0, 200);
};

// getParameter(1) and getParameter(2) are two questions, so each has values of its own.
function note(reading, item, whole, event) {
  const [value = String(item.value), ...args] = whole ?? [];
  const asked = JSON.stringify([item.args ?? [], args]);
  if (!reading.answers.has(asked) && reading.answers.size >= QUESTIONS) {
    reading.more = true;
    return;
  }
  const { values } = add(reading.answers, asked, () => ({ values: new Map(), args: item.args, event }));
  if (values.size <= FEW) values.set(String(value), String(item.value));
}

function sideOf(opened, page) {
  const { chosen, items } = choosePages(opened, page);
  const [readings, requests, stores, scripts] = [new Map(), new Map(), new Map(), new Map()];
  for (const i of items) {
    if (i.kind === 'take') {
      const r = add(readings, i.name, () => ({
        count: 0,
        group: i.group,
        answers: new Map(), // Arguments -> { values: what was shown by the whole value, event }
        event: opened.eventOf(i),
      }));
      r.count += callsOf(i);
      if (i.value !== undefined) note(r, i, wholeOf(opened.session, i), () => opened.eventOf(i));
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

// Questions that both asked and that gave something else. `some` have a value in common as well. What gives many values
// in one recording changes by itself, so it is only counted.
function otherValues(a, b, limit) {
  const rows = [];
  let [changing, isCut] = [0, false];
  for (const [name, r] of a) {
    const other = b.get(name);
    if (!other || NOISE.has(r.group)) continue;
    isCut ||= !!(r.more || other.more);
    for (const [asked, one] of r.answers) {
      const two = other.answers.get(asked);
      if (!two) continue;
      const shared = [...one.values.keys()].filter((v) => two.values.has(v)).length;
      if (shared === one.values.size && shared === two.values.size) {
        if (shared <= FEW) continue;
        changing++;
      } else if (one.values.size > FEW || two.values.size > FEW) changing++;
      else rows.push({ name, one, two, shared });
    }
  }
  const only = (x, y) => [...x.values].find(([v]) => !y.values.has(v)) ?? [...x.values][0];
  const short = (text) => text.slice(0, 120);
  return {
    total: rows.length,
    ...(changing && { left_out: changing, left_out_are: `questions with more than ${FEW} values in one recording` }),
    ...(isCut && { note: `Of an API only the first ${QUESTIONS} different arguments were compared.` }),
    items: rows.slice(0, limit).map(({ name, one, two, shared }) => ({
      api: name,
      ...(one.args?.length && { asked: fromPage('value', { value: short(JSON.stringify(one.args)) }) }),
      data: fromPage('value', { values: [short(only(one, two)[1]), short(only(two, one)[1])] }),
      ...(shared && { some: true }),
      events: [one.event(), two.event()],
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
        items: changed.slice(0, limit).map(([name, s]) => ({
          data: fromPage('script', { name }),
          a: s.script,
          b: b.scripts.get(name).script,
          sizes: [s.size, b.scripts.get(name).size],
        })),
      },
      same_code_elsewhere: {
        total: moved.length,
        items: moved.slice(0, limit).map(([name, s]) => ({
          data: fromPage('script', { values: [name, digests.get(s.digest)] }),
          script: s.script,
        })),
      },
    },
    note: 'Event and script numbers belong to the recording they came from. A page that was open longer or was clicked does more, so compare what is there, not only how much.',
  };
}
