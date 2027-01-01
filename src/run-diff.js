// Two runs of one page side by side: which calls, requests and messages came in both, and where they first differ.
// Every thread is lined up by itself, because threads do not wait for each other in the same way twice.
import { align } from './alignment.js';
import { callsOf } from './counts.js';
import { md5 } from './digests.js';
import { errorOf, host } from './names.js';
import { askedIn, laneNames, orderApart } from './request-order.js';
import { cameTheSameWay, headersApart, isOfTheVisit, rulesApart } from './run-parts.js';

const KINDS = new Set(['take', 'store', 'message', 'send', 'wasm']);
// Two visits never agree on these, so by themselves they are no reason why a page went another way.
const RESTLESS = new Set(['Timing', 'Randomness', 'Movement and input']);
const AGAIN = new Set(['take', 'message', 'wasm']);

const pathOf = (url) => {
  const u = URL.parse(url ?? '');
  return u?.host ? `${u.host}${u.pathname}` : String(url ?? '').split(/[?#]/)[0];
};
const nameOf = (i) => (i.kind === 'send' ? `${i.method ?? 'GET'} ${pathOf(i.url)}` : (i.name ?? ''));
const wordOf = (i) => `${i.kind} ${i.how ?? ''} ${nameOf(i)}`;

function laneOf(item) {
  if (item.kind === 'send') return 'network';
  if (!item.mark) return 'browser';
  if (item.worker) return `worker ${/^blob:/.test(item.worker) ? 'blob' : pathOf(item.worker)}`;
  return host(item.url ?? '') || 'page';
}
const threadOf = ({ kind, mark }) => (kind === 'send' || !mark ? '' : `${mark[0]}:${mark[1]}`);

function commonest(words) {
  const counts = Map.groupBy(words, (w) => w);
  return [...counts].sort((a, b) => b[1].length - a[1].length)[0]?.[0];
}

// The threads of one run: name -> steps. The same call again and again is one step.
function lanesOf(items) {
  const threads = Map.groupBy(
    items.filter((i) => KINDS.has(i.kind)),
    (i) => `${threadOf(i)} ${threadOf(i) ? '' : laneOf(i)}`,
  );
  const lanes = new Map();
  for (const list of threads.values()) {
    list.sort((a, b) => (a.mark && b.mark ? a.mark[2] - b.mark[2] : a.at - b.at));
    const steps = [];
    for (const item of list) {
      const word = wordOf(item);
      const last = steps.at(-1);
      if (last?.word === word && AGAIN.has(item.kind) && samePlace(last.item, item)) {
        last.items.push(item);
        last.calls += callsOf(item);
      } else steps.push({ word, item, items: [item], calls: callsOf(item) });
    }
    const placed = list.filter((i) => i.worker || /^https?:/.test(i.url));
    const name = commonest(placed.map(laneOf)) ?? laneOf(list[0]);
    let [free, n] = [name, 1];
    while (lanes.has(free)) free = `${name} #${++n}`;
    lanes.set(free, steps);
  }
  return lanes;
}
const samePlace = ({ who: a }, { who: b }) => a?.script === b?.script && a?.line === b?.line && a?.column === b?.column;

const text = (value) => (value === undefined ? undefined : typeof value === 'string' ? value : JSON.stringify(value));
// "value 3, other 2": how often each value came, in the order of the values.
function timesOf({ items }) {
  const times = new Map();
  for (const i of items) times.set(text(i.value) ?? '', (times.get(text(i.value) ?? '') ?? 0) + callsOf(i));
  return [...times]
    .sort(([x], [y]) => (x < y ? -1 : 1))
    .map(([value, n]) => `${value} ${n}`)
    .join(', ');
}
function wholeText(value) {
  const v = value && typeof value === 'object' && 'kind' in value ? value.value : value;
  if (v instanceof Uint8Array) return `${v.length} bytes, md5 ${md5(v)}`;
  return typeof v === 'bigint' ? `${v}n` : v;
}
/** What a call was given and gave, whole: an event itself only has the beginning of a long value. */
export function wholeOf(session, item) {
  const whole = session?.raws.get(item.id);
  return whole && [whole.value, ...(whole.args ?? [])].map(wholeText);
}
// What a step asked for and got, call by call: [{ said, times }], and the same call twice in a row is one entry.
function callsInOrder({ items, session }) {
  const out = [];
  for (const i of items) {
    const long = wholeOf(session, i);
    const said = JSON.stringify([i.args ?? null, i.value ?? null, long]);
    if (out.at(-1)?.said === said) out.at(-1).times += callsOf(i);
    else out.push({ said, args: i.args, value: i.value, long, times: callsOf(i) });
  }
  return out;
}
// The first call that is another one, for steps that agree on everything else.
function otherCall(a, b) {
  const [x, y] = [callsInOrder(a), callsInOrder(b)];
  const n = x.findIndex(({ said, times }, k) => said !== y[k]?.said || times !== y[k]?.times);
  if (n < 0) return null;
  const nth = x.slice(0, n).reduce((sum, c) => sum + c.times, 1);
  const show = (c) => c && { call: nth, ...(c.args !== undefined && { args: c.args }), value: c.value };
  const [p, q] = [show(x[n]), show(y[n])];
  // The same call, but not as often one after the other.
  if (x[n].said === y[n]?.said)
    return [
      { ...p, times: x[n].times },
      { ...q, times: y[n].times },
    ];
  // Both begin alike: show the place where they part.
  const part = x[n]?.long?.findIndex((v, k) => v !== y[n]?.long?.[k]) ?? -1;
  const [v, w] = [x[n]?.long?.[part], y[n]?.long?.[part]];
  if (typeof v === 'string' && typeof w === 'string') {
    let from = 0;
    while (from < v.length && v[from] === w[from]) from++;
    Object.assign(p, { from, text: v.slice(from, from + SHOWN) });
    Object.assign(q, { from, text: w.slice(from, from + SHOWN) });
  }
  return [p, q];
}
const sameBytes = (a, b) => a.length === b.length && a.every((byte, n) => byte === b[n]);
const NONE = new Uint8Array();
const SHOWN = 100; // Letters of a long value behind the place where two part
// What was sent or answered, by content. A body that was not kept is said, since it can be another one.
function bodies(a, b) {
  const out = {};
  for (const [field, part, size] of [
    ['sent content', 'upload', 'sent'],
    ['answer', 'body', 'received'],
  ]) {
    // prettier-ignore
    const [x, y] = [a, b].map(({ item, kept }) => kept?.[part] ?? (item[size] ? null : NONE));
    if (x && y && sameBytes(x, y)) continue;
    if (!x && !y && a.item[size] === b.item[size]) out[`${field}, not kept`] = [a.item[size], b.item[size]];
    else out[field] = [x, y].map((bytes) => (bytes ? `${bytes.length} bytes, md5 ${md5(bytes)}` : 'not kept'));
  }
  const [x, y] = [a, b].map(({ kept }) => kept?.messages ?? []);
  const n = x.findIndex((m, k) => !y[k] || !!m.sent !== !!y[k].sent || !sameBytes(m.bytes, y[k].bytes));
  if (n >= 0 || x.length !== y.length) out.messages = [x, y].map((all) => `${all.length}, the first other one is ${(n < 0 ? x.length : n) + 1}`); // prettier-ignore
  return out;
}

const VALUES = 5; // Of a loop, in one answer
const BEFORE = 2; // Of them, equal ones in front of the first other one
// The values around the first one that differs. `from` is its number if they are not the first ones.
function valuesApart(x, y) {
  if (x.length < 2 && y.length < 2) return [x[0], y[0]];
  const first = x.findIndex((value, n) => value !== y[n]);
  const at = first < 0 ? x.length : first; // One has all of the other, and more
  const from = at < VALUES ? 0 : at - BEFORE;
  const shown = [x, y].map((all) => all.slice(from, from + VALUES));
  return from ? shown.map((values) => ({ from: from + 1, first_other: at + 1, values })) : shown;
}

// What two steps with the same word do not have in common: field -> [in a, in b]
function changes(a, b) {
  const out = {};
  const compare = (name, x, y) => {
    if (text(x) !== text(y)) out[name] = [x, y];
  };
  const values = ({ items }) => [...new Set(items.map((i) => text(i.value)).filter((v) => v !== undefined))];
  const [x, y] = [values(a), values(b)];
  if (x.join('\n') !== y.join('\n')) out.value = valuesApart(x, y);
  // A loop that ran more often is another way too. So is one that got its answers in other numbers.
  if (a.calls !== b.calls) out.calls = [a.calls, b.calls];
  else if (!out.value && x.length > 1 && timesOf(a) !== timesOf(b))
    out['calls of each value'] = [timesOf(a), timesOf(b)];
  compare('args', a.item.args, b.item.args);
  if (a.item.kind === 'send') {
    compare('address', a.item.url, b.item.url);
    compare('status', a.item.status, b.item.status);
    compare('error', errorOf(a.item)?.told, errorOf(b.item)?.told);
    compare('sent', a.item.sent, b.item.sent);
  }
  if (a.item.kind === 'send' && a.kept !== undefined) Object.assign(out, bodies(a, b));
  if (a.item.kind === 'send') Object.assign(out, headersApart(a.item, b.item));
  if (a.item.kind === 'store') {
    compare('size', a.item.size, b.item.size);
    Object.assign(out, rulesApart(a.item, b.item));
  }
  const other = Object.keys(out).length ? null : otherCall(a, b);
  if (other) out['one call'] = other;
  return Object.keys(out).length ? out : undefined;
}

function compareLane(name, a, b) {
  // The same line of code is a better match than any other use of the same name. Scripts that are new on every visit
  // have no such lines, so what is left is matched by its name alone. Values do not count: they are what is compared.
  const strong = ({ word, item: { who } }) => `${word} ${pathOf(who?.url)} ${who?.line}:${who?.column}`;
  const sure = align(a.map(strong), b.map(strong));
  const pairs = [];
  let [i, j] = [0, 0];
  for (const [x, y] of [...sure, [a.length, b.length]]) {
    const near = align(a.slice(i, x).map((s) => s.word), b.slice(j, y).map((s) => s.word)); // prettier-ignore
    pairs.push(...near.map(([p, q]) => [p + i, q + j]));
    if (x < a.length) pairs.push([x, y]);
    [i, j] = [x + 1, y + 1];
  }
  const rows = [];
  const together = []; // [step in a, step in b, their row or nothing]
  const alone = (is, step) => rows.push({ is, lane: name, [is === 'gone' ? 'a' : 'b']: step });
  [i, j] = [0, 0];
  for (const [x, y] of [...pairs, [a.length, b.length]]) {
    while (i < x) alone('gone', a[i++]);
    while (j < y) alone('added', b[j++]);
    if (x === a.length && y === b.length) break;
    const fields = changes(a[x], b[y]);
    const row = fields && changedRow(name, [a[x], b[y]], fields, isOfTheVisit(fields));
    if (row) rows.push(row);
    together.push([a[x], b[y], row]);
    [i, j] = [x + 1, y + 1];
  }
  return { name, a: a.length, b: b.length, rows, together };
}
const changedRow = (lane, [a, b], fields, restless) => ({
  is: 'changed',
  lane,
  a,
  b,
  fields,
  restless: restless || undefined,
});

// Requests are a lane of their own. Those that changed sides with a call of the page get that into their row.
function compareOrder(lanes, a, b) {
  const [namesA, namesB] = [laneNames(a), laneNames(b)];
  const calls = new Map(
    lanes.map(({ name, together }) => [name, together.filter(([{ item }]) => !RESTLESS.has(item.group))]),
  );
  const { name, rows, together } = lanes.find((lane) => lane.name === 'network') ?? { together: [] };
  for (const pair of together) {
    const [x, y, known] = pair;
    const lane = askedIn(namesA, x);
    const apart = lane && lane === askedIn(namesB, y) && orderApart(x, y, calls.get(lane));
    if (!apart) continue;
    const { order, isSure } = apart;
    if (known) {
      known.fields.order = order;
      if (isSure) known.restless = undefined;
    } else {
      pair[2] = changedRow(name, [x, y], { order }, !isSure);
      rows.push(pair[2]);
    }
  }
}

// The visits of a recording, oldest first: { n: number from 1, url, page, since, until, events }. A page that was open
// before the recording began counts as one.
export function runsOf(session) {
  const seen = new Set(session.visits.map((v) => v.page));
  const before = [...session.pages.values()].filter((p) => !seen.has(p.id)).map((p) => ({ ...p, page: p.id }));
  const all = [...session.visits, ...before].sort((x, y) => x.since - y.since);
  return all.map(({ url, page, since }, n) => {
    const until = all.find((other, k) => k > n && other.page === page)?.since ?? Infinity;
    const run = { n: n + 1, url, page, since, until };
    return { ...run, events: itemsOf(session, run).length };
  });
}
export function itemsOf(session, { page, since, until }) {
  return session.items.filter((i) => !i.own && !i.world && i.page === page && i.at >= since && i.at < until);
}
// The run somebody means who names none: the last visit to the address where most happened.
export function mainRun(runs) {
  const busiest = runs.reduce((best, r) => (best && best.events >= r.events ? best : r), undefined);
  return runs.findLast((r) => pathOf(r.url) === pathOf(busiest.url) && r.events * 4 > busiest.events);
}
// What a run is compared with when nobody says it: the visit before to the same address.
export const runBefore = (runs, run) => runs.findLast((r) => r.n < run.n && pathOf(r.url) === pathOf(run.url));

const isRestless = ({ a, b }) => RESTLESS.has((a ?? b).item.group);
const placeOf = ({ a, b }) => Math.min(a?.since ?? Infinity, b?.since ?? Infinity);

// Gives { lanes: [{ name, a, b, same, changed, gone, added }], rows: what differs by time, first: { value, path },
// elsewhere: [[item, item]] calls that are the same but came from another line or through other functions }.
// `first` leaves out clocks, random numbers and the mouse; `value` is a call that gave something else, `path` one that
// only one run has. The sessions hold bodies and long values; without them those are compared by size and beginning.
export function compareRuns(itemsA, itemsB, sessionA, sessionB) {
  const lanes = [];
  const sides = [[itemsA, sessionA], [itemsB, sessionB]]; // prettier-ignore
  const [a, b] = sides.map(([items, session]) => {
    const start = items.reduce((n, i) => Math.min(n, i.at), Infinity);
    const made = lanesOf(items);
    for (const steps of made.values())
      for (const s of steps) {
        s.since = s.item.at - start;
        s.session = session;
        if (session && s.item.kind === 'send') s.kept = session.bodies.get(s.item.id) ?? null;
      }
    return made;
  });
  for (const name of new Set([...a.keys(), ...b.keys()]))
    lanes.push(compareLane(name, a.get(name) ?? [], b.get(name) ?? []));
  compareOrder(lanes, a, b);
  const alike = lanes.map(({ together }) => together.filter(([, , row]) => !row));
  const rows = lanes.flatMap((l) => l.rows).sort((x, y) => placeOf(x) - placeOf(y));
  for (const row of rows) if (isRestless(row)) row.restless = true;
  const count = (list, is) => list.filter((r) => r.is === is).length;
  return {
    lanes: lanes.map(({ rows: own, together: _, ...l }, n) => ({
      ...l,
      same: alike[n].length,
      changed: count(own, 'changed'),
      gone: count(own, 'gone'),
      added: count(own, 'added'),
    })),
    rows,
    elsewhere: alike
      .flat()
      .map(([x, y]) => [x.item, y.item])
      .filter(([x, y]) => !cameTheSameWay(x, y)),
    first: firstOf(rows),
  };
}
/** Where two runs part, among these rows of their comparison. */
export function firstOf(rows) {
  const telling = rows.filter((r) => !r.restless && r.lane !== 'network' && r.lane !== 'browser');
  return { value: telling.find((r) => r.is === 'changed'), path: telling.find((r) => r.is !== 'changed') };
}
