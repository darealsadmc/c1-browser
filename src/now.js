// The open browser at a glance, and what is new in it since the last question. Short on purpose: both are asked often.
import { gapsOf, heading, itemLine, limited, pageNumber } from './follow.js';
import { LIVE } from './running.js';
import { fromPage } from './untrusted.js';

const SHOWN = 10;
const NAMES = 8; // Of the readings of one kind
const KEPT = 200; // Ends of earlier answers
const hasFailed = (item) => !!item.error || item.status >= 400;
const hostOf = (url) => (URL.canParse(url) ? new URL(url).host : '(no address)');
const isTheirs = (item) => !item.own;

function pageRow(opened, page, items) {
  const { visits, ended } = opened.session;
  const sends = items.filter((i) => i.kind === 'send');
  const failed = sends.filter(hasFailed).length;
  const times = visits.filter((v) => v.page === page.id).length;
  return {
    page: pageNumber(opened, page.id),
    url: page.url,
    since: new Date(page.since).toISOString(),
    ...(times > 1 && { visits: times }),
    events: items.length,
    requests: sends.length,
    ...(failed && { failed_requests: failed }),
    ...(page.closed && { closed: new Date(page.closed).toISOString() }),
    ...(ended.has(page.process) && { ended: true }),
  };
}

// Pages that somebody asked to stop. `process` is what it takes to let one go on.
const stopsOf = (opened, items, limit) =>
  limited(
    items.map((i) => itemLine(opened, i, { process: i.pid })),
    limit,
  );

export function browserNow(open, { limit = 20 }) {
  const { since, name, parts } = open.running();
  if (since === undefined) {
    return {
      running: false,
      note: 'No C1 browser is open. Saved recordings can still be asked; "instances" lists them.',
    };
  }
  const started = new Date(since).toISOString();
  if (!name) return { running: true, started, recording: false, note: 'It was started without its recorder.' };
  const opened = open(LIVE);
  const { session, live } = opened;
  const still = session.items.filter((i) => i.kind === 'pause' && !i.over);
  const byPage = Map.groupBy(session.items.filter(isTheirs), (i) => i.page);
  const pages = opened.pages.toSorted((a, b) => b.since - a.since);
  return {
    running: true,
    recording: LIVE,
    started,
    megabytes: Math.round(live.read / 1e5) / 10,
    parts: parts.length,
    events: session.items.length,
    pages: limited(
      pages.slice(0, limit).map((p) => pageRow(opened, p, byPage.get(p.id) ?? [])),
      limit,
      pages.length,
    ),
    ...(still.length && { stops: stopsOf(opened, still, limit) }),
    note: 'Newest page first. closed is when its tab was closed; ended means that the process of the page is gone. Private windows are not recorded.',
    gaps: gapsOf(opened),
  };
}

function hostRow(opened, [host, items]) {
  const sum = (field) => items.reduce((n, i) => n + (i[field] ?? 0), 0);
  const failed = items.filter(hasFailed).length;
  return {
    host,
    requests: items.length,
    sent: sum('sent'),
    received: sum('received'),
    ...(failed && { failed_requests: failed }),
    ...rangeOf(opened, items),
  };
}
const rangeOf = (opened, items) => ({
  event: opened.eventOf(items[0]),
  ...(items.length > 1 && { last_event: opened.eventOf(items.at(-1)) }),
});

function groupRow(opened, [group, items]) {
  const names = [...new Set(items.map((i) => i.name))];
  return {
    group,
    events: items.length,
    readings: names.slice(0, NAMES),
    ...(names.length > NAMES && { left_out: names.length - NAMES }),
    ...rangeOf(opened, items),
  };
}

function rowsBy(items, key, row, limit) {
  const all = [...Map.groupBy(items, key)].sort((a, b) => b[1].length - a[1].length);
  return limited(all.slice(0, limit).map(row), limit, all.length);
}

// How much of everything was read. A process that is slow to write tells of a moment that is already past, so what is
// new cannot be found by its time.
const LISTS = ['visits', 'scripts', 'finished', 'late'];
const markOf = ({ session }) => ({
  count: session.items.length,
  at: session.now,
  of: new WeakRef(session),
  read: Object.fromEntries(LISTS.map((name) => [name, session[name].length])),
});

// Where the last question ended: a mark, or only { count, at }, the number of events by then and the date.
function startOf(opened, since) {
  if (!since) return { count: 0, at: -Infinity };
  const item = opened.momentOf(since);
  return { count: item.id, at: item.at };
}

function newsSince(opened, start, { page, limit = SHOWN }) {
  const { session } = opened;
  const wanted = page === undefined ? undefined : opened.pages[page - 1]?.id;
  if (page !== undefined && !wanted) throw new Error(`This recording has ${opened.pages.length} pages`);
  const isWanted = (x) => isTheirs(x) && (!wanted || x.page === wanted);
  // A session that was read again, such as after a change of what is hidden, has other lists.
  const isMarked = start.of?.deref() === session;
  const newIn = (name, isLater) =>
    (isMarked ? session[name].slice(start.read[name]) : session[name].filter(isLater)).filter(
      (x) => !x.veiled && isWanted(x),
    );
  const isEarlier = (i) => i.id <= start.count;
  const late = isMarked ? newIn('late').filter(isEarlier) : [];
  const items = [...late, ...session.items.slice(start.count).filter(isWanted)];
  const of = (kind) => items.filter((i) => i.kind === kind);
  const visits = newIn('visits', (v) => v.since > start.at);
  const code = newIn('scripts', (s) => s.at > start.at);
  const ended = newIn('finished', (i) => i.at + i.took > start.at);
  const later = ended.filter((i) => isEarlier(i) && !late.includes(i));
  const lists = {
    pages: limited(
      visits.map((v) => ({ page: pageNumber(opened, v.page), url: v.url, ms: Math.round(v.since - opened.started) })),
      limit,
    ),
    code: limited(
      code.map((s) => ({ ...opened.scriptOf(s), kind: s.kind, url: s.url, page: pageNumber(opened, s.page) })),
      limit,
    ),
    requests: rowsBy(
      of('send'),
      (i) => hostOf(i.url),
      (row) => hostRow(opened, row),
      limit,
    ),
    readings: rowsBy(
      of('take'),
      (i) => i.group,
      (row) => groupRow(opened, row),
      limit,
    ),
    cookies: rowsBy(
      of('store'),
      (i) => i.name,
      ([name, list]) => ({ data: fromPage('value', { name }), events: list.length, ...rangeOf(opened, list) }),
      limit,
    ),
    messages: limited(
      of('message').map((i) => itemLine(opened, i)),
      limit,
    ),
    wasm_calls: limited(
      of('wasm').map((i) => itemLine(opened, i)),
      limit,
    ),
    stops: stopsOf(opened, of('pause'), limit),
    ended_later: limited(
      later.map((i) => itemLine(opened, i)),
      limit,
    ),
  };
  const last = session.items.at(-1);
  return {
    total: items.length,
    ...(last && { until: opened.eventOf(last) }),
    ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list.total)),
  };
}

export class News {
  #told = new Map(); // Where each recording was left, by its name and page
  #ends = new Map(); // The same by the event an answer ended with, for who asks with `since`

  of(opened, { since, page, limit }) {
    const name = opened.live?.name ?? opened.name;
    const key = `${name} ${page ?? ''}`;
    const before = this.#told.get(key);
    const start = since === undefined ? (before ?? startOf(opened)) : this.#since(opened, name, since);
    const news = newsSince(opened, start, { page, limit });
    const mark = markOf(opened);
    this.#told.set(key, mark);
    if (news.until) this.#ends.set(`${name} ${news.until}`, mark);
    if (this.#ends.size > KEPT) this.#ends.delete(this.#ends.keys().next().value);
    return {
      ...heading(opened),
      ...news,
      ...(since === undefined && !before && { note: 'The first question, so this is everything so far.' }),
      ...(news.until && { next: `since: ${news.until}` }),
      gaps: gapsOf(opened),
    };
  }

  #since(opened, name, since) {
    const mark = this.#ends.get(`${name} ${since}`);
    return mark?.of.deref() === opened.session ? mark : startOf(opened, since);
  }
}
