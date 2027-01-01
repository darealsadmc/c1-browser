// What the panel in a chat shows of one page: numbers and names, and single events when somebody opens a row. The panel
// itself is in src/panel; it gets nothing but this.
import { isFailed } from './counts.js';
import { place } from './overview.js';
import { fromPage } from './untrusted.js';

const STEPS = 48; // Of the activity chart
const ROWS = 6; // A panel sits between messages, so it stays short
const LINES = 40; // Of an opened row
const LANES = ['run', 'take', 'send', 'store', 'message'];

const hostOf = (url) => (URL.canParse(url) ? new URL(url).host || url.slice(0, 60) : String(url).slice(0, 60));
const top = (groups, weight) => [...groups].sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, ROWS);
const TOLD = 5; // Hosts and scripts in the answer for an agent
const sum = (list, of) => list.reduce((n, i) => n + (of(i) ?? 0), 0);
const scriptOf = (item) => item.who?.url || '(no address)';

function timeline(items, from, to) {
  const step = Math.max(1, (to - from) / STEPS);
  const lanes = Object.fromEntries(LANES.map((kind) => [kind, Array(STEPS).fill(0)]));
  for (const i of items) {
    const lane = lanes[i.kind];
    if (lane) lane[Math.min(STEPS - 1, Math.floor((i.at - from) / step))] += i.kind === 'run' ? (i.ms ?? 0) : 1;
  }
  return LANES.map((kind) => ({ kind, counts: lanes[kind].map((n) => Math.round(n)) }));
}

// The page somebody asked for, or the last one that was opened.
function choose(opened, page) {
  const web = opened.pages.map((p, n) => ({ ...p, number: n + 1 })).filter((p) => /^(https?|file):/.test(p.url));
  const chosen = page === undefined ? web.at(-1) : web.find((p) => p.number === page);
  if (!chosen)
    throw new Error(page === undefined ? 'No site is open in this recording yet' : `There is no page ${page}`);
  return { web, chosen };
}

const OPENED = {
  reads: (item, name) => item.kind === 'take' && item.group === name,
  host: (item, name) => item.kind === 'send' && hostOf(item.url) === name,
  script: (item, name) => ['take', 'send', 'store'].includes(item.kind) && scriptOf(item) === name,
};
export const ROW_KINDS = Object.keys(OPENED);

export function sitePanel(opened, { page, row, name }) {
  const { web, chosen } = choose(opened, page);
  const items = opened.session.items.filter((i) => !i.own && !i.world && i.page === chosen.id);
  const by = (kind) => items.filter((i) => i.kind === kind);
  const from = items.reduce((n, i) => Math.min(n, i.at), Infinity);
  const to = items.reduce((n, i) => Math.max(n, i.at + (i.ms ?? 0)), 0);
  const sends = by('send');
  const event = (list) => opened.eventOf(list[0]);

  const groups = {
    reads: Map.groupBy(by('take'), (i) => i.group ?? 'Other'),
    hosts: Map.groupBy(sends, (i) => hostOf(i.url)),
    scripts: Map.groupBy(
      items.filter((i) => i.who || i.kind === 'run'),
      scriptOf,
    ),
  };
  // How many there are of each, since only the first are listed
  const total = Object.fromEntries(Object.entries(groups).map(([name, list]) => [name, list.size]));
  const reads = top(groups.reads, (l) => l.length).map(([group, list]) => ({
    group,
    count: list.length,
    event: event(list),
  }));
  const hosts = top(groups.hosts, (l) => sum(l, (i) => i.sent) + l.length).map(([host, list]) => ({
    host: fromPage('request', { url: host }),
    count: list.length,
    event: event(list),
    sent: sum(list, (i) => i.sent),
    received: sum(list, (i) => i.received),
    failed: list.filter(isFailed).length,
  }));
  const scripts = top(groups.scripts, (l) => sum(l, (i) => i.ms) + l.length / 1e3).map(([url, list]) => ({
    script: fromPage('script', { url }),
    ms: Math.round(sum(list, (i) => i.ms)),
    reads: list.filter((i) => i.kind === 'take').length,
    event: event(list),
  }));
  const totals = {
    events: items.length,
    reads: by('take').length,
    requests: sends.length,
    hosts: total.hosts,
    sent: sum(sends, (i) => i.sent),
    received: sum(sends, (i) => i.received),
    stores: by('store').length,
    ms: Math.round(sum(by('run'), (i) => i.ms)),
  };
  const where = { recording: opened.name, page: chosen.number, live: !!opened.live };
  const told = {
    ...where,
    note: 'The person sees this as a panel. overview, events and why give you the details',
    site: fromPage('page', { url: chosen.url }),
    totals,
    total,
    reads: reads.map(({ group, count, event: e }) => ({ group, count, event: e })),
    hosts: hosts.slice(0, TOLD),
    scripts: scripts.slice(0, TOLD),
  };
  const panel = {
    view: 'site',
    ...where,
    site: fromPage('page', { url: chosen.url }),
    seconds: Math.round((to - from) / 100) / 10 || 0,
    totals,
    pages: web.map((p) => ({ page: p.number, site: fromPage('page', { url: p.url }) })),
    activity: items.length ? timeline(items, from, to) : [],
    total,
    reads,
    hosts,
    scripts,
    ...(row && openedRow(opened, items, { row, name, from })),
  };
  return { panel, told };
}

function openedRow(opened, items, { row, name, from }) {
  const list = items.filter((i) => OPENED[row](i, name));
  return { row, name: fromPage('script', { name }), events: list.length, lines: lines(opened, list, from) };
}
function lines(opened, items, from) {
  return items
    .slice(-LINES)
    .reverse()
    .map((i) => ({
      event: opened.eventOf(i),
      seconds: Math.round((i.at - from) / 10) / 100,
      data: fromPage('value', {
        name: i.kind === 'send' ? `${i.method ?? 'GET'} ${i.url}` : i.name,
        ...(i.value !== undefined && i.value !== 'undefined' && { value: String(i.value).slice(0, 160) }),
      }),
      who: fromPage('script', { name: place(i.who) }),
    }));
}
