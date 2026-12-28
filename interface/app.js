// The C1 page: one state, five views. The worker sends what happened; the views show the part that passes the filters.
import { Lanes } from './charts.js';
import { detail } from './detail.js';
import { bytes, clock, el, host, plural, say, under } from './format.js';
import { request } from './platform.js';
import { parseRules } from './rules.js';
import { events, overview, readings, requests, scripts, watching } from './views.js';
import { Visits } from './visits.js';

const $ = id => document.getElementById(id);
const TABS = ['Overview', 'Requests', 'Readings', 'Scripts', 'Events', 'Watch'];
const items = [];
let pages = [];
let status = null;
let scrolled = null;
let front = null; // The page in the tab in front, which this page follows until somebody chooses a site.
let due = 0;
let looked = { page: null, count: -1, at: 0 }; // What the two slow questions of the overview were last asked about.
const visits = new Visits(localStorage);

const app = {
  state: { tab: decodeURIComponent(location.hash.slice(1)) || 'Overview', page: null, span: 0, range: null, query: '', kind: '', measure: 'sent', rows: 200, chosen: null, paused: false },
  set(more) {
    Object.assign(app.state, more);
    draw();
  },
  open(tab) {
    history.replaceState(null, '', `#${tab}`);
    $('view').scrollTop = 0;
    app.set({ tab, chosen: null });
  },
  rules: { watch: [], stop: [] },
  left: null,
  change: null,
  async setRules(rules) {
    app.rules = rules;
    draw();
    await request(`rules/${encodeURIComponent(JSON.stringify(rules))}`);
  },
  goOn: pid => request(`continue/${pid}`),
  forgetVisits() {
    visits.forget();
    app.change = null;
    draw();
  },
  siteOf: item => pages.find(p => p.id === item.page)?.url ?? '',
  find(query) {
    $('find').value = query;
    app.set({ query });
  },
};
if (!TABS.includes(app.state.tab)) app.state.tab = 'Overview';

const lanes = new Lanes((from, to) => {
  $('span').value = 'drag';
  app.set({ span: 'drag', range: [from, to] });
});

const policy = window.trustedTypes?.createPolicy('c1-worker', { createScriptURL: () => 'worker.js' });
const worker = new Worker(policy ? policy.createScriptURL('') : 'worker.js', { type: 'module' });
const waiting = new Map();
let asked = 0;
const ask = question => new Promise(answer => {
  waiting.set(++asked, answer);
  worker.postMessage({ ...question, to: asked });
});
worker.onmessage = ({ data }) => {
  if (data.to) {
    waiting.get(data.to)(data.answer);
    waiting.delete(data.to);
    return;
  }
  for (const i of data.items ?? []) items[i.id - 1] = i;
  if (data.pages) pages = data.pages;
  if (data.state) {
    status = data.state;
    app.rules = parseRules(status.rules);
  }
  if (pages.some(p => p.id === status?.front)) front = status.front;
  if (data.trouble) $('state').textContent = `The recording cannot be read: ${data.trouble}`;
  if (!app.state.paused) due ||= setTimeout(draw, 300);
};
worker.onerror = e => { $('state').textContent = `C1 could not start: ${e.message}`; };

const current = () => pages.find(p => p.id === app.state.page) ?? pages.find(p => p.id === front) ?? pages.findLast(p => /^https?:/.test(p.url)) ?? pages.at(-1);

function chosenItems() {
  const { page, span, range, query, tab } = app.state;
  const only = page === 'all' ? null : current()?.id;
  const mine = items.filter(i => i && !i.own && (!only || i.page === only));
  const start = mine.reduce((n, i) => Math.min(n, i.at), Infinity);
  const end = mine.reduce((n, i) => Math.max(n, i.at + (i.took ?? 0)), 0);
  const [from, to] = span === 'drag' ? range : [Number(span) ? Math.max(start, end - span) : start, end];
  const words = query.toLowerCase();
  const list = mine.filter(i => i.at >= from && i.at <= to && (!words || `${say(i)} ${under(i)} ${i.who?.url ?? ''} ${i.url ?? ''} ${i.group ?? ''}`.toLowerCase().includes(words)));
  if (tab === 'Events' || tab === 'Requests') list.sort((a, b) => a.at - b.at);
  return { list, from, to: Math.max(to, from + 1), start };
}

function drawSites() {
  const now = current();
  const label = p => `${host(p.url)}${new URL(p.url, 'http://x').pathname.slice(0, 40)}`;
  const options = [...pages].reverse().map(p => el('option', { value: p.id, selected: p.id === app.state.page }, label(p)));
  const next = [el('option', { value: '', selected: !app.state.page }, now ? label(now) : 'No site opened yet'), ...options, el('option', { value: 'all', selected: app.state.page === 'all' }, 'All sites')];
  const same = next.length === $('site').options.length && next.every((o, i) => o.text === $('site').options[i].text && o.selected === $('site').options[i].selected);
  if (!same && document.activeElement !== $('site')) $('site').replaceChildren(...next);
}

// What left the computer, and what is new since the last visit. Both look through everything, so they are asked for now and then only.
async function look(page, count) {
  if (looked.page === page && looked.count === count) return;
  const early = looked.page === page ? looked.at + 2500 - Date.now() : 0;
  if (early > 0) {
    // Nothing else may happen that would draw the page again.
    due ||= setTimeout(draw, early);
    return;
  }
  if (looked.page !== page) app.left = app.change = null;
  looked = { page, count, at: Date.now() };
  const [left, visit] = await Promise.all([ask({ ask: 'left', page }), page && ask({ ask: 'visit', page })]);
  if (looked.page !== page) return;
  app.left = Array.isArray(left) ? left : null;
  app.change = visit?.summary ? visits.note(visit.url, visit.since, visit.summary) : null;
  due ||= setTimeout(draw, 300);
}

function drawStops() {
  const now = items.filter(i => i?.kind === 'pause' && !i.over);
  $('stopped').hidden = !now.length;
  $('stopped').replaceChildren(...now.slice(-3).map(i => el('div', { class: 'bar' },
    el('button', { type: 'button', class: 'cut', onclick: () => choose(i.id) }, el('b', {}, `${host(app.siteOf(i))} stands still`), ` after ${i.name}`),
    el('button', { type: 'button', class: 'plain', onclick: () => app.goOn(i.pid) }, 'Continue'))));
}

function drawState() {
  if (!status) return;
  $('keep').hidden = !status.temporary;
  if (!status.recording) {
    $('state').textContent = 'C1 was started without recording.';
    return;
  }
  const behind = status.behind > 1e6 ? `, ${bytes(status.behind)} still to read` : '';
  const lost = status.problems.length ? `, ${plural(status.problems.length, 'gap')}` : '';
  $('state').textContent = `Recorded ${bytes(status.read)}${behind}${lost}. ${status.temporary ? 'Removed when the browser closes.' : 'Stays on this computer.'}`;
  $('state').title = status.problems.join('\n');
  // The page then shows the last ordinary site, so it has to say that this is not the one in front.
  if (status.front === 'private') $('state').textContent = 'The tab in front is private, so it is not recorded. This is another site.';
}

function draw() {
  clearTimeout(due);
  due = 0;
  drawSites();
  drawState();
  drawStops();
  for (const b of $('tabs').children) b.setAttribute('aria-selected', String(b.textContent === app.state.tab));
  const { list, from, to, start } = chosenItems();
  const view = $('view');
  const top = view.scrollTop;
  const focus = document.activeElement?.closest?.('[data-id]')?.dataset.id;
  scrolled = null;
  if (app.state.tab === 'Watch') {
    // Typing a rule must not be interrupted by news.
    if (!view.querySelector('form')?.contains(document.activeElement)) view.replaceChildren(watching(app, items.filter(Boolean)));
    return;
  }
  if (!items.length || (!list.length && !app.state.query && app.state.span !== 'drag')) {
    view.replaceChildren(el('div', { class: 'empty' }, el('h2', {}, 'Open a site'), el('p', {}, 'Everything it runs, reads, sends and stores appears here while it happens.')));
    return;
  }
  if (app.state.tab === 'Events') {
    const [node, move] = events(app, list, view);
    view.replaceChildren(node);
    scrolled = move;
  } else {
    view.replaceChildren({ Overview: overview, Requests: requests, Readings: readings, Scripts: scripts }[app.state.tab](app, list, lanes));
    if (app.state.tab === 'Overview') {
      lanes.set({ items: list, from, to, start });
      look(app.state.page === 'all' ? null : current()?.id, items.length);
    }
  }
  view.scrollTop = top;
  scrolled?.();
  if (focus) view.querySelector(`[data-id="${focus}"]`)?.focus({ preventScroll: true });
}

function choose(id) {
  const box = $('detail');
  app.state.chosen = id;
  box.hidden = !id;
  if (id) detail(box, items[id - 1], { app, ask, choose, item: id => items[id - 1], close: () => choose(null) });
}

$('tabs').append(...TABS.map(t => el('button', { type: 'button', role: 'tab', onclick: () => app.open(t) }, t)));
$('view').onclick = e => {
  const row = e.target.closest('[data-id], [data-pick]');
  if (row?.dataset.id) choose(Number(row.dataset.id));
  else if (row) app.find(row.dataset.pick);
};
$('view').onscroll = () => scrolled?.();
$('site').onchange = e => app.set({ page: e.target.value || null });
$('span').onchange = e => app.set({ span: e.target.value });
$('find').oninput = e => app.set({ query: e.target.value });
$('pause').onclick = () => {
  app.state.paused = !app.state.paused;
  $('pause').setAttribute('aria-pressed', String(app.state.paused));
  $('pause').textContent = app.state.paused ? 'Resume' : 'Pause';
  if (!app.state.paused) draw();
};
$('keep').onclick = async () => {
  await request('keep');
  status.temporary = false;
  drawState();
};
$('full').onclick = () => window.open(location.href);
$('full').hidden = innerWidth >= 900;
onkeydown = e => { if (e.key === 'Escape') choose(null); };
matchMedia('(prefers-color-scheme: dark)').onchange = draw;
window.c1 = { choose, clock }; // For tests
draw();
