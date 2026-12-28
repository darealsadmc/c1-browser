// The C1 page: one state, five views. The worker sends what happened; the views show the part that passes the filters.
import { Lanes } from './charts.js';
import { detail, scriptDetail } from './detail.js';
import { bytes, clock, el, host, plural, say, under } from './format.js';
import { morphChildren } from './morph.js';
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
let ready = false; // Once what was recorded before this page was opened has been read.
let held = false; // While a button is down, nothing may move under it.
let rowsBefore = 0;
let front = null; // The page in the tab in front, which this page follows until somebody chooses a site.
let due = 0;
let looked = { page: null, count: -1, at: 0 }; // What the two slow questions of the overview were last asked about.
const visits = new Visits(localStorage);

const app = {
  state: { tab: decodeURIComponent(location.hash.slice(1)) || 'Overview', page: null, span: 0, range: null, query: '', kind: '', measure: 'sent', show: 'all', open: [], dismissed: [], rows: 200, chosen: null, paused: false, picked: false },
  set(more) {
    Object.assign(app.state, more);
    draw();
  },
  // With `query`, only what fits it is shown. Such a filter was not typed, so it ends with the view it was made for.
  open(tab, query) {
    history.replaceState(null, '', `#${tab}`);
    $('view').scrollTop = 0;
    if (innerWidth < 900) choose(null);
    const next = query ?? (app.state.picked ? '' : app.state.query);
    $('find').value = next;
    app.set({ tab, query: next, picked: !!query, ...(query && { show: 'all' }) });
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
  script(url) {
    app.state.chosen = `script ${url}`;
    $('detail').hidden = false;
    scriptDetail($('detail'), url, { items: items.filter(i => i && (app.state.page === 'all' || i.page === current()?.id)), ask, choose, close: () => choose(null) });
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
  if (status && status.behind < 1e6) ready = true;
  if (!app.state.paused) later(300);
};
worker.onerror = e => { $('state').textContent = `C1 could not start: ${e.message}`; };

// Not more often than drawing is quick, so that a busy site cannot make the page slow.
let cost = 0;
function later(ms) { due ||= setTimeout(draw, Math.max(ms, cost * 5)); }

const current = () => pages.find(p => p.id === app.state.page) ?? pages.find(p => p.id === front) ?? pages.findLast(p => /^https?:/.test(p.url)) ?? pages.at(-1);

function chosenItems() {
  const { page, span, range, query, tab } = app.state;
  const only = current()?.id;
  const mine = items.filter(i => i && !i.own && (page === 'all' || (only && i.page === only)));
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
    later(early);
    return;
  }
  if (looked.page !== page) app.left = app.change = null;
  looked = { page, count, at: Date.now() };
  const [left, visit] = await Promise.all([ask({ ask: 'left', page }), page && ask({ ask: 'visit', page })]);
  if (looked.page !== page) return;
  app.left = Array.isArray(left) ? left : null;
  app.change = visit?.summary ? visits.note(visit.url, visit.since, visit.summary) : null;
  later(300);
}

function drawStops() {
  const crashed = items.filter(i => i?.kind === 'crash' && !i.over && !app.state.dismissed.includes(i.id));
  const now = items.filter(i => i?.kind === 'pause' && !i.over);
  $('stopped').hidden = !now.length && !crashed.length;
  morphChildren($('stopped'), el('div', {}, ...now.slice(-3).map(i => el('div', { class: 'bar' },
    el('button', { type: 'button', class: 'cut', onclick: () => choose(i.id) }, el('b', {}, `${host(app.siteOf(i))} stands still`), ` after ${i.name}`),
    el('button', { type: 'button', class: 'plain', onclick: () => app.goOn(i.pid) }, 'Continue'))), ...crashed.slice(-2).map(i => el('div', { class: 'bar' },
    el('button', { type: 'button', class: 'cut', onclick: () => choose(i.id) }, el('b', { class: 'bad' }, `${i.part ? 'A frame of ' : ''}${host(app.siteOf(i))} ${i.name}`), i.because && ` ${i.because}`),
    el('button', { type: 'button', class: 'plain', onclick: () => app.set({ dismissed: [...app.state.dismissed, i.id] }) }, 'Hide')))));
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

// Puts a view on the page. What did not change stays the very same element.
const show = (...nodes) => morphChildren($('view'), el('div', {}, ...nodes));
const message = (title, text, ...more) => el('div', { class: 'empty', 'data-key': 'empty' }, el('h2', {}, title), el('p', {}, text), ...more);

function draw() {
  clearTimeout(due);
  due = 0;
  if (held) return;
  const began = performance.now();
  drawSites();
  drawState();
  drawStops();
  for (const b of $('tabs').children) b.setAttribute('aria-selected', String(b.textContent === app.state.tab));
  drawView();
  cost = performance.now() - began;
}

function drawView() {
  const view = $('view');
  const { tab, query, span, page } = app.state;
  scrolled = null;
  if (tab === 'Watch') {
    show(watching(app, items.filter(Boolean)));
    return;
  }
  if (!ready) {
    const read = status?.read ?? 0;
    const whole = read + (status?.behind ?? 0);
    show(message('Reading what was recorded', whole ? `${bytes(read)} of ${bytes(whole)}` : 'One moment', el('div', { class: 'progress' }, el('i', { width: `${whole ? read / whole * 100 : 0}%` }))));
    return;
  }
  const { list, from, to, start } = chosenItems();
  const filter = query && el('div', { class: 'filter', 'data-key': 'filter' }, el('span', { class: 'cut' }, 'Only what fits ', el('b', {}, query)), el('button', { class: 'plain', type: 'button', onclick: () => app.open(tab, '') }, 'Clear'));
  if (!list.length) {
    if (!pages.length) show(message('Open a site', 'Everything it runs, reads, sends and stores appears here while it happens.'));
    else show(filter, message('Nothing here', query || span !== '0' && span ? 'Nothing fits the filter or the time you chose.' : 'This site has done nothing yet.'));
    return;
  }
  if (tab === 'Events') {
    const [node, fill, rows] = events(app, list, view);
    show(filter, node);
    // Newest first: what somebody is reading further down must not slide away.
    if (view.scrollTop > 60 && rows > rowsBefore && rowsBefore) view.scrollTop += (rows - rowsBefore) * 44;
    rowsBefore = rows;
    const box = view.querySelector('.events');
    if (box) {
      box.style.height = node.querySelector('.events')?.style.height ?? box.style.height;
      scrolled = () => fill(box);
      fill(box);
    }
    return;
  }
  show(filter, { Overview: overview, Requests: requests, Readings: readings, Scripts: scripts }[tab](app, list));
  if (tab === 'Overview') {
    const box = view.querySelector('.lanes');
    if (lanes.node.parentNode !== box) box.append(lanes.node);
    lanes.set({ items: list, from, to, start });
    look(page === 'all' ? null : current()?.id, items.length);
  }
}

function choose(id) {
  const box = $('detail');
  app.state.chosen = id;
  box.hidden = !id;
  if (id) detail(box, items[id - 1], { app, ask, choose, item: id => items[id - 1], close: () => choose(null) });
}

$('tabs').append(...TABS.map(t => el('button', { type: 'button', role: 'tab', onclick: () => app.open(t) }, t)));
$('view').onclick = e => {
  const row = e.target.closest('[data-id], [data-script]');
  if (row?.dataset.id) choose(Number(row.dataset.id));
  else if (row) app.script(row.dataset.script);
};
$('view').onscroll = () => scrolled?.();
$('view').onpointerdown = () => { held = true; };
// The click comes right after the button is let go, and has to find what was pressed.
const release = () => setTimeout(() => {
  held = false;
  if (!app.state.paused) later(0);
}, 30);
onpointerup = release;
onpointercancel = release;
$('site').onchange = e => app.set({ page: e.target.value || null });
$('span').onchange = e => app.set({ span: e.target.value });
$('find').oninput = e => app.set({ query: e.target.value, picked: false });
$('pause').onclick = () => {
  app.state.paused = !app.state.paused;
  $('pause').setAttribute('aria-pressed', String(app.state.paused));
  $('pause').title = app.state.paused ? 'Go on showing what happens' : 'Hold this view still. Recording goes on';
  $('pause').setAttribute('aria-label', app.state.paused ? 'Resume' : 'Pause');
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
