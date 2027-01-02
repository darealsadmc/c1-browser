// The C1 page: one state and its views. The worker sends what happened; the views show the part that passes the
// filters.
import { withoutAnswer } from './answer-filter.js';
import { agents } from './agents.js';
import { ChatView } from './chat-view.js';
import { TimeColumns } from './charts.js';
import { functionDetail, siteDetail, stackDetail } from './calls-detail.js';
import { Code } from './code-panes.js';
import { columnMenu, hideMenu, menuCloses } from './column-menu.js';
import { isSampled } from './counts.js';
import { Columns } from './columns.js';
import { apiDetail, detail, scriptDetail } from './detail.js';
import { execution } from './execution-view.js';
import { filterOf, insideOf, only as term, termsOf } from './filter.js';
import { fingerprint, hangPictures } from './fingerprint-view.js';
import { keptTable } from './kept.js';
import { diffView, runDetail } from './diff-view.js';
import { Digests } from './script-digests.js';
import { Jobs } from './jobs.js';
import { ListEnd } from './list-end.js';
import { halfNow, Layout } from './layout.js';
import { Latest } from './latest.js';
import { scriptsOf } from './navigator.js';
import { filesOf } from './file-tree.js';
import { NowAndThen, sourceList, sourceOf, sourceRows } from './sources-list.js';
import { FollowAgent } from './follow-agent.js';
import { keptList } from './recordings.js';
import { searchView } from './search-view.js';
import { hangFlow } from './flow-graph.js';
import { hangGraph } from './graph.js';
import { bytes, clock, codeName, count, el, host, KINDS, plural, say, setGiven, since } from './format.js';
import { ROW, tsv } from './grid.js';
import { morphChildren } from './morph.js';
import { PARTIES } from './parties.js';
import { request } from './platform.js';
import { markView, rail, VIEWS } from './rail.js';
import { hasMarked, isMarked, listenForMarks, markedText } from './rows-in-sight.js';
import { Palette } from './palette.js';
import { KeyNumbers } from './overview-charts.js';
import { SHOW, TYPES, typeOf } from './request-kinds.js';
import { Counts } from './time-columns.js';
import { parseRules } from './rules.js';
import { apis, block, breakpoints, network, overview, scripts, trace } from './views.js';
import { blindBlock } from './blind-view.js';
import { notTaken, settingsView } from './settings-view.js';
import { forgetEvents, knowEvents } from './event-groups.js';
import { Passed, Stock } from './stock.js';
import { givenNames } from './names.js';
import { timeline } from './timeline-view.js';
import { SmallPictures } from './small-pictures.js';
import { stretchBar, stretchDiff } from './stretches.js';
import { Course, opcodesByName, placeSaid, tracerView } from './tracer-view.js';
import { BytesView } from './bytes-view.js';
import { Sources, sourcesOf, termFor } from './pins.js';
import { consoleLines } from './console-view.js';
import { mutedButton, sourceBar, sourceMenu } from './source-bar.js';
import { FilterPanel } from './filter-panel.js';
import { RequestColumns } from './request-columns.js';
import { Names } from './given-names.js';
import { Provenance } from './provenance.js';
import { Marks } from './marks.js';
import { Tracer } from './tracer.js';
import { tabBar, ViewTabs } from './view-tabs.js';
import { vmValueDetail } from './vm-detail.js';
import { Planned } from './planned.js';
import { Visits } from './visits.js';
import { watchSize } from './watch-size.js';

const $ = (id) => document.getElementById(id);
const items = [];
const stock = new Stock(items);
const passed = new Passed();
let totals = []; // The engine's own numbers of calls, without who made them
let pages = [];
let status = null;
let ready = false; // Once what was recorded before this page was opened has been read.
let held = false; // While a button is down, nothing may move under it.
let front = null; // The page in the tab in front, which this page follows until somebody chooses a site.
let looked = { page: null, count: -1, at: 0 }; // What the two slow questions of the overview were last asked about.
let sourced = { page: undefined, count: -1, at: 0 }; // The same for the list of scripts
const visits = new Visits(localStorage);
let refused = null; // A file that could not be shown, { name, why }, until the person goes on
let opened = null; // The names of the files that are shown instead of this browser's session.
let trouble = '';
let broken = ''; // Why the worker that reads the recording can say nothing any more
let begun = 0; // When it was started
const PATIENCE = 5000; // Milliseconds without a word from it before the page says so
let seen = null; // The moment the trace was last scrolled to
const met = new Set(); // Stops that were shown already
let stepping = null; // The process that was told to go on to its next call
let looks = Math.floor(Math.random() * 2 ** 30); // An agent may ask at the same time, so the numbers begin anywhere
let removing = false;
let runList = null; // What the Diff view can choose from
let reading; // The part of a second recording that is read
let searched = 0; // The part of the recording the search has looked through
let checked = false; // Whether Claude is connected; that takes a second, so only when somebody looks.

const labels = new WeakMap(); // Button -> { text, back }: what it says when it does not answer a press
// A button says for a moment what came of a press. A second press before that is over does not lose its name.
function sayOn(node, words, ms, isBad = false) {
  const label = labels.get(node) ?? { text: node.textContent };
  clearTimeout(label.back);
  node.textContent = words;
  node.classList.toggle('bad', isBad);
  label.back = setTimeout(() => {
    node.textContent = label.text;
    node.classList.remove('bad');
    labels.delete(node);
  }, ms);
  labels.set(node, label);
}

const app = {
  state: {
    tab: decodeURIComponent(location.hash.slice(1)) || 'Overview',
    page: null,
    span: 0,
    range: null,
    head: null,
    query: '',
    kind: '',
    level: '',
    show: 'all',
    part: 'scripts',
    lines: 'script',
    surface: '',
    party: '',
    source: '',
    counted: false,
    into: false,
    how: 'tree',
    focus: null,
    closed: new Set(),
    code: undefined,
    runs: { a: undefined, b: undefined, isOther: false, only: '', all: false },
    asked: { text: '', exact: false, group: '' },
    unfolded: new Set(),
    search: '',
    row: null,
    a: null,
    sort: {},
    dismissed: [],
    chosen: null,
    paused: false,
    picked: false,
  },
  set(more) {
    // What was marked belongs to what was shown before. In a field the selection is the cursor of whoever types there.
    if (!document.activeElement?.matches('input, textarea')) getSelection().removeAllRanges();
    Object.assign(app.state, more);
    refused = null;
    draw();
  },
  // A button of a view changes the filter.
  filterBy(query) {
    $('find').value = query;
    app.set({ query });
  },
  // With `query`, only what fits it is shown. Such a filter was not typed, so it ends with the view it was made for.
  open(tab, query, isStep = true) {
    if (isStep) leave();
    history.replaceState(null, '', `#${tab}`);
    $('view').scrollTop = 0;
    if (innerWidth < 900) choose(null);
    const next = query ?? (app.state.picked ? '' : app.state.query);
    $('find').value = next;
    app.set({ tab, query: next, picked: !!query, ...(query && { show: 'all' }) });
    if (isStep) arrive();
  },
  // For the code view, which is somewhere else once a script is loaded.
  leave: () => leave(),
  arrive: () => arrive(),
  turn: (way) => turn(way),
  canTurn: (way) => tabs.trail.canTurn(way),
  item: (id) => items[id - 1],
  // What code did, for one script or for all: the tree, the graph or the stacks.
  execute(script, how = 'tree') {
    Object.assign(app.state, { focus: script, how, closed: new Set() });
    app.open('Execution');
  },
  // The rows of a view as JSON Lines: what is shown now, or with a second stretch what differs.
  async slice(view, stretches) {
    const { from, until, ...what } = about();
    const { text, error } = await ask({ ask: 'slice', view, stretches: stretches ?? [[from, until]], ...what });
    if (error) throw new Error(error);
    return text;
  },
  compare: (view) => aside('diff', (box) => stretchDiff(box, view, { app, close: () => choose(null) })),
  traced: null, // The last answer of the worker for that view
  ends: undefined, // API -> where its values were recognised, see src/probes.js; undefined until the worker answered
  isSampled: false, // Whether the recording has CPU time
  // API -> the engine's number of calls in what is shown, or null when the filter asks for more than the recorder
  // counts
  counts: null,
  rules: { watch: [], stop: [] },
  start: 0, // When the chosen page began; all times count from there.
  room: 0, // The width of the view
  sources: [], // All scripts of the page, from the worker
  grids: new Map(), // The tables in sight
  tsv: (name) => tsv(app.grids.get(name)),
  columns: new Columns(localStorage),
  chooseColumns: (name, at) => columnMenu(app, name, app.grids.get(name).every, at),
  // A value or a body, to be taken apart step by step. What is no text comes as hex.
  takeApart(text, isHex) {
    bytesTool ??= new BytesView(app);
    bytesTool.set(text, isHex ? 'hex' : '');
    app.open('Bytes');
  },
  async copy(text, node) {
    await navigator.clipboard.writeText(text);
    sayOn(node, 'Copied', 900);
  },
  // Says on the button why nothing was copied.
  refuse: (words, node) => sayOn(node, words, 4000, true),
  refused: '', // Why the last order about agents was not taken
  left: null,
  change: null,
  async setRules(rules) {
    app.rules = rules;
    draw();
    await request(`rules/${encodeURIComponent(JSON.stringify(rules))}`);
  },
  // Shown once the browser has taken it, so that the page never claims more or less than what holds.
  async setAgents(next) {
    app.refused = '';
    try {
      await request(`agents/${encodeURIComponent(JSON.stringify(next))}`);
      if (status?.agents) status.agents = { ...status.agents, ...next };
    } catch {
      app.refused = 'Rejected by the browser: not a valid site name. Nothing changed.';
    }
    draw();
  },
  // What is recorded, and how long it is kept. Only what is named changes.
  async setSettings(more) {
    try {
      const { settings } = await request(`settings/${encodeURIComponent(JSON.stringify(more))}`);
      if (status) status.settings = settings;
      app.unset = '';
    } catch {
      app.unset = notTaken;
    }
    draw();
  },
  unset: '', // Why the last of them was not taken
  rights: () => ({ level: 'read', sites: [], hidden: [], ...status?.agents, connected: undefined, levels: undefined }),
  // check, on or off. The browser says in its state how it went.
  async connect(what) {
    if (status?.claude) status.claude = { ...status.claude, doing: true };
    draw();
    try {
      await request(`connect/${what}`);
      // The browser only says whether the order worked, so once C1 is removed it is asked what holds now.
      removing = what === 'off';
    } catch {
      /* Without an answer the page shows the command instead. */
    }
  },
  siteNow: () => current()?.url ?? '',
  goOn: (pid) => request(`continue/${pid}`),
  // A second window with this visit run again up to this call. The browser starts the harness for it.
  async replayTo(id) {
    const { mark } = await ask({ ask: 'mark', id });
    try {
      app.replay = (await request(`replay/${mark.join(':')}`))?.replay ?? null;
    } catch {
      app.replay = {
        doing: false,
        ok: false,
        text: 'the browser did not take the order; one replay can be open at a time',
      };
    }
    draw();
  },
  replay: null, // The last replay that was asked for here, as the browser tells it
  canReplay: (item) => !opened && !!status && item.kind === 'take' && !item.world,
  // To the next recorded call of the same thread. The view goes along.
  stepOn(pid) {
    // The stop it leaves stands until the browser has gone on, and is not the next one.
    stepping = { pid, from: standing().findLast((i) => i.pid === pid)?.id };
    return request(`next/${pid}`);
  },
  // `path` begins with the number of the function, then the variable and what is inside it.
  async look(pid, path) {
    const id = ++looks;
    await request(`look/${encodeURIComponent(JSON.stringify({ pid, id, path }))}`);
    return ask({ ask: 'looked', id });
  },
  forgetVisits() {
    visits.forget();
    app.change = null;
    draw();
  },
  siteOf: (item) => pages.find((p) => p.id === item.page)?.url ?? '',
  script: (id) =>
    aside(`script ${id}`, (box) =>
      scriptDetail(box, id, { items: ofPage(), app, ask, choose, close: () => choose(null) }),
    ),
  function(name, row) {
    app.state.row = row;
    aside(`function ${name}`, (box) =>
      functionDetail(box, name, { app, ask, about: about(), choose, close: () => choose(null) }),
    );
  },
  stack: (key) =>
    aside(`stack ${key}`, (box) =>
      stackDetail(
        box,
        app.traced.data.find((g) => g.key === key),
        { app, ask, choose, close: () => choose(null) },
      ),
    ),
  event: (id) => choose(id),
  // One value of the VM at the step the view stands at, or what its call was given.
  get names() {
    return names;
  },
  pickTime: (from, to) => pickTime(from, to),
  get marks() {
    return marks;
  },
  get digests() {
    return digests;
  },
  markMenu: (thing, e) => markMenu(thing, e),
  get behind() {
    return backed.data;
  },
  get blind() {
    return blinded.data?.spots;
  },
  get requestColumns() {
    return requestColumns;
  },
  vmValue: (slot, n = tracer.now.n) =>
    aside(`value ${slot}`, (box) => vmValueDetail(box, slot, { n, tracer, app, close: () => choose(null) })),
  site: (site, call) =>
    aside(`site ${site?.at ?? call?.at}`, (box) =>
      siteDetail(box, { site, call }, { app, choose, close: () => choose(null) }),
    ),
  // What marks in code are about, and how much there is by now.
  recorded: () => ({ about: about(), count: items.length }),
  code: (who) => code.open(who),
  // The Diff view: which two runs, and which rows of them.
  runDiff(more) {
    app.state.runs = { ...app.state.runs, ...more };
    draw();
  },
  async runs(side, choice) {
    const [where, name] = choice.split(' ');
    if (where === 'file') $('other').click();
    else if (where === 'kept') await loadRuns({ recording: kept.list.find((r) => r.name === name) });
    else if (name) app.runDiff({ [side]: Number(name), ...(side === 'b' && { isOther: where === 'other' }) });
  },
  runRow(n) {
    const { isOther } = app.state.runs;
    const at = app.grids.get('runs')?.rows.findIndex((r) => r.n === n) ?? -1;
    if (at >= 0) reveal('runs', at);
    aside(`run ${n}`, async (box) => {
      const row = await ask({ ask: 'runRow', n });
      if (app.state.chosen === `run ${n}` && !row.error)
        runDetail(box, row, { app, choose, close: () => choose(null), isOther });
    });
  },
  search(question) {
    app.state.asked = { ...app.state.asked, ...question };
    if (app.state.tab === 'Search') later(200);
    else app.open('Search');
  },
  // The code of a place for the details: small, or below the table when that pane is open.
  small(who) {
    if (!docked()) return code.small(who);
    code.follow(who);
    return [];
  },
  // The edge between the halves of a request.
  edgeOfHalves: (node) => layout.edge(node, halfNow),
  // A request below its list or beside it.
  arrange() {
    layout.open('below', !layout.isOpen('below'));
    arranged();
    lose();
  },
  setDock(isOpen) {
    layout.open('dock', isOpen);
    draw();
    if (isOpen) code.follow(items[app.state.chosen - 1]?.who);
  },
  api: (name) =>
    aside(`api ${name}`, (box) => apiDetail(box, name, { items: ofPage(), app, choose, close: () => choose(null) })),
};
const ofPage = () => items.filter((i) => i && (app.state.page === 'all' || i.page === current()?.id));
// --- Back and forward: every view, detail and place in code is a step, with the filter and the time it had.
const tabs = new ViewTabs(); // Each has a history of its own
const OF_PLACE = [
  'tab',
  'page',
  'query',
  'picked',
  'party',
  'source',
  'show',
  'part',
  'lines',
  'kind',
  'level',
  'how',
  'focus',
  'surface',
  'span',
  'range',
  'head',
  'code',
];
let shown = null; // The detail that is open: { name, open }
let isTurning = false;
const stateNow = () => ({
  ...Object.fromEntries(OF_PLACE.map((k) => [k, app.state[k]])),
  tops: scrollers().map((box) => box.scrollTop),
  detail: shown,
  at: app.state.tab === 'Code' ? code.view.place : undefined,
  vm: app.state.tab === 'VM' ? tracer.place : undefined,
});
// What scrolls in a view: itself, and the panes in it that scroll by themselves. Code keeps its own height.
const scrollers = () => [$('view'), ...$('view').querySelectorAll('.pane, .byte-result, .talk-log')];
let owed = []; // Heights to come back to, [number of the scroller, height], for those whose rows are not there yet
function payHeights() {
  const all = scrollers();
  owed = owed.filter(([n, top]) => {
    if (!all[n] || all[n].scrollHeight - all[n].clientHeight < top) return true;
    all[n].scrollTop = top;
    return false;
  });
}
const leave = () => {
  if (!isTurning) tabs.trail.stay(stateNow());
};
function arrive() {
  if (isTurning) return;
  const { tab, page, query } = app.state;
  const now = stateNow();
  const { id, at } = now.at ?? {};
  const spotted = id !== undefined && code.view.doc.places.placeOf(at);
  const script = tab === 'Code' && app.sources?.find((s) => s.id === code.view.doc?.id);
  const said =
    shown?.name ??
    (!spotted && script
      ? codeName(script)[0]
      : spotted
        ? `${codeName(app.sources?.find((s) => s.id === id) ?? code.view.doc)[0]}:${spotted.line}:${spotted.column}`
        : now.vm
          ? placeSaid(now.vm)
          : tab);
  tabs.trail.go({ ...now, key: JSON.stringify([tab, page, query, shown?.name, id, at, now.vm]), said });
  drawTurns();
}
function drawTurns() {
  $('turn-back').disabled = !tabs.trail.canTurn(-1);
  $('turn-on').disabled = !tabs.trail.canTurn(1);
  const bar = el('div', {}, ...tabBar(tabs, { go: goTab, close: closeTab, open: openTab }));
  $('opened').hidden = !bar.childElementCount;
  morphChildren($('opened'), bar);
}
function turn(way) {
  if (!tabs.trail.canTurn(way)) return;
  leave();
  stand(tabs.trail.turn(way));
}
// Puts everything the way it was at a place.
function stand({ detail: open, tops, at, vm, key, said, ...state }) {
  isTurning = true;
  refused = null;
  if (vm) tracer.stand(vm);
  Object.assign(app.state, state);
  $('find').value = state.query;
  $('party').value = state.party;
  $('span').value = state.span;
  history.replaceState(null, '', `#${state.tab}`);
  if (open) open.open();
  else choose(null);
  draw();
  isLost = false; // The height they left is the one they come back to
  owed = [...tops.entries()];
  payHeights();
  if (at) code.show(at);
  isTurning = false;
  drawTurns();
}
function goTab(at) {
  leave();
  tabs.go(at);
  stand(tabs.trail.now);
}
function openTab() {
  if (!tabs.trail.now) arrive();
  leave();
  tabs.open();
  drawTurns();
}
function closeTab(at = tabs.at) {
  if (tabs.places.length < 2) return;
  leave();
  const isShown = at === tabs.at;
  tabs.close(at);
  if (isShown) stand(tabs.trail.now);
  else drawTurns();
}
function aside(name, fill) {
  leave();
  shown = { name, open: () => aside(name, fill) };
  app.state.chosen = name;
  arranged();
  $('detail').hidden = false;
  fill($('detail'));
  lose();
  arrive();
}
if (!VIEWS.includes(app.state.tab)) app.state.tab = 'Overview';

function pickTime(from, to) {
  $('span').value = 'drag';
  app.set({ span: 'drag', range: [from, to], head: null });
}
const goTo = (at) => app.set({ head: at });
const strip = new TimeColumns('strip-chart', pickTime);
const requestChart = new TimeColumns('request-chart', pickTime); // Of the overview
const KIND_SERIES = Object.entries(KINDS).map(([colour, title]) => ({ title, colour }));
const TYPE_SERIES = Object.entries(TYPES).map(([type, [title]]) => ({ title, colour: `type-${type}` }));
const kindCounts = new Counts(KIND_SERIES.length, (i) => Object.keys(KINDS).indexOf(i.kind));
const typeCounts = [0, 1].map(() => new Counts(TYPE_SERIES.length, (i) => Object.keys(TYPES).indexOf(typeOf(i))));
app.numbers = new KeyNumbers();
$('strip').append(strip.node);

const policy = window.trustedTypes?.createPolicy('c1-worker', {
  createScriptURL: (name) => (name === 'vm-worker.js' ? name : 'worker.js'),
});
const waiting = new Map();
let worker;
let asked = 0;
const jobs = new Jobs($('job'));
const stopWorker = () => {
  ask({ ask: 'stop' });
};
const STOPS = {
  search: {
    done: () => searched,
    stop: () => {
      stopWorker();
      found.stop();
    },
  },
  loadRuns: { done: () => reading ?? 0, stop: stopWorker },
};
const ask = (question) =>
  new Promise((answer) => {
    const end = jobs.ask(question, STOPS[question.ask]);
    waiting.set(++asked, (given) => {
      end();
      answer(given);
    });
    worker.postMessage({ ...question, to: asked });
  });

const layout = new Layout(localStorage);
const tracer = new Tracer(
  () => new Worker(policy ? policy.createScriptURL('vm-worker.js') : 'vm-worker.js', { type: 'module' }),
  (ms) => later(ms),
  (job) => jobs.start(job),
  (change) => {
    leave();
    change();
    arrive();
  },
);
const course = new Course(tracer);
const provenance = new Provenance((slot, n) => tracer.ask('origin', { slot, n }));
let bytesTool = null;
let chat = null;
const names = new Names((ms) => later(ms));
const digests = new Digests(ask);
const marks = new Marks(names, { digests, tell: (news) => worker?.postMessage(news) });
const compared = new Latest(ask, (ms) => again(ms), 5000);
const found = new Latest(ask, (ms) => again(ms), 5000);
const ended = new Latest(ask, (ms) => again(ms), 5000);
const surfaced = new Latest(ask, (ms) => again(ms), 5000);
const pins = new Sources(localStorage);
const insides = new Latest(ask, (ms) => again(ms), 5000);
const requestColumns = new RequestColumns(localStorage, new Latest(ask, (ms) => again(ms), 5000));
app.smallPictures = new SmallPictures(ask);
const filterPanel = new FilterPanel((query) => {
  $('find').value = query;
  app.set({ query, picked: false });
});
const backed = new Latest(ask, (ms) => again(ms), 5000);
const blinded = new Latest(ask, (ms) => again(ms), 5000); // What the recording cannot tell
const stacked = new Latest(ask, (ms) => again(ms), 2500);
const listed = new Latest(ask, (ms) => again(ms), 5000); // The functions for the list of sources
const fileTree = new NowAndThen((ms) => again(ms));
const scriptList = new NowAndThen((ms) => again(ms));
const code = new Code({ app, ask, dock: $('dock') });
// A request can take the place below the table, where the pane for code is otherwise.
const isBelow = () => document.body.classList.contains('below') && !$('detail').hidden;
const arranged = () =>
  document.body.classList.toggle(
    'below',
    innerWidth >= 900 && layout.isOpen('below') && items[app.state.chosen - 1]?.kind === 'send',
  );
const docked = () => layout.isOpen('dock') && innerWidth >= 900 && app.state.tab !== 'Code' && !isBelow();
// The script that did most of what is recorded, until somebody chooses one. One without an address can be a line typed
// in the console, so it comes last. The longest, when none did anything: a recording of the steps of V8 has a script
// and no events.
function busiest() {
  const n = new Map();
  const ONE = 1e9; // More than all that one without an address does
  for (const { who, world } of ofPage())
    if (!world && who?.script !== undefined) n.set(who.script, (n.get(who.script) ?? (who.url ? ONE : 0)) + 1);
  if (n.size || !ready) return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
  return app.sources?.toSorted((a, b) => (b.size ?? 0) - (a.size ?? 0))[0]?.id;
}

// Not more often than drawing is quick, so that a busy site cannot make the page slow. Nobody waits longer than MOST
// for it.
const MOST = 2000;
let cost = 0;
const nextDraw = new Planned(draw);
const listEnd = new ListEnd($('view'));
function later(ms) {
  nextDraw.in(Math.max(ms, Math.min(cost * 3, MOST)));
}
// For a question that is to be asked again because the recording has grown. A paused view has no use for that, and the
// drawing would let in what the pause holds back.
function again(ms) {
  if (ms <= 0 || !app.state.paused) later(ms);
}

function hear({ data }) {
  if (data.to) {
    waiting.get(data.to)?.(data.answer);
    waiting.delete(data.to);
    return;
  }
  if (data.searched !== undefined) {
    searched = data.searched;
    if (reading !== undefined) reading = data.searched;
    if (['Search', 'Diff'].includes(app.state.tab)) later(100);
    return;
  }
  for (const i of data.items ?? []) items[i.id - 1] = i;
  if (data.items) stock.forget();
  if (data.items) marks.add(data.items, items);
  knowEvents(data.items ?? []);
  app.isSampled ||= isSampled(data.items ?? []);
  if (data.totals) totals = totals.concat(data.totals);
  if (data.pages) pages = data.pages;
  if (data.state) {
    status = data.state;
    app.rules = parseRules(status.rules);
    if (status.replay) app.replay = status.replay;
    if (removing && status.claude && !status.claude.doing) app.connect('check');
  }
  if (pages.some((p) => p.id === status?.front)) front = status.front;
  trouble = data.trouble ?? (data.state ? '' : trouble);
  if (status && status.behind < 1e6) ready = true;
  if (!app.state.paused) later(0);
}

// Stays in the page until something else is read, because nothing else will come.
function breakOff(why) {
  broken ||= why;
  later(0);
}

// Without a worker nothing more will come, so the reason has to stand in the page.
addEventListener('error', (e) => {
  if (!worker) breakOff(`${e.message}  ${e.filename?.split('/').pop() ?? ''}:${e.lineno}`);
});

// Reads the session of this browser, files somebody chose, or a recording that was kept.
function read(files, recording) {
  const isFile = !!(files || recording);
  const list = recording && app.state.tab === 'Recordings' && scrollers().map((box) => box.scrollTop);
  worker?.terminate();
  items.length = 0;
  stock.forget();
  passed.forget();
  forgetEvents({ areReplaced: true });
  waiting.clear(); // Nobody answers them any more
  jobs.clear();
  marks.forget();
  digests.forget();
  named = null;
  totals = [];
  app.traced = null;
  app.isSampled = false;
  pages = [];
  status = front = null;
  ready = false;
  trouble = '';
  looked = { page: null, count: -1, at: 0 };
  sourced = { page: undefined, count: -1, at: 0 };
  app.left = app.change = null;
  app.sources = [];
  app.state.code = undefined;
  code.forget();
  stacked.forget();
  listed.forget();
  ended.forget();
  insides.forget();
  surfaced.forget();
  app.smallPictures.forget();
  backed.forget();
  blinded.forget();
  tracer.forget({ files: files && [...files], recording });
  provenance.forget();
  found.forget();
  compared.forget();
  runList = null;
  for (const [name, sites] of kept.sites) if (!sites) kept.sites.delete(name); // The worker that was asked is gone
  kept.at = 0;
  opened = files ? [...files].map((f) => f.name) : recording && [recording.name];
  worker = new Worker(policy ? policy.createScriptURL('worker.js') : 'worker.js', { type: 'module' });
  worker.onmessage = hear;
  begun = Date.now();
  broken = '';
  // An import without a file ends a worker with an event that has no message.
  worker.onerror = (e) =>
    breakOff(
      e.message
        ? `${e.message}  ${e.filename?.split('/').pop() ?? ''}:${e.lineno}`
        : 'worker.js or a file it imports did not load',
    );
  worker.onmessageerror = () => breakOff('a message of the worker could not be read');
  worker.postMessage({ begin: true, files: files && [...files], recording });
  choose(null);
  app.set({
    tab: isFile || app.state.tab === 'Recordings' ? 'Overview' : app.state.tab,
    page: null,
    span: 0,
    range: null,
    head: null,
    query: '',
    party: '',
    source: '',
    focus: null,
    a: null,
    closed: new Set(),
    dismissed: [],
  });
  $('party').value = '';
  $('span').value = '0';
  $('find').value = '';
  history.replaceState(null, '', `#${app.state.tab}`);
  tabs.clear();
  // The list of recordings is the same whatever is open, so back leads to it.
  if (list) tabs.trail.go({ ...stateNow(), tab: 'Recordings', tops: list, key: 'Recordings', said: 'Recordings' });
  arrive();
}

const current = () =>
  pages.find((p) => p.id === app.state.page) ??
  pages.find((p) => p.id === front) ??
  pages.findLast((p) => /^https?:/.test(p.url)) ??
  pages.at(-1);

// What was typed and what was picked beside it are one filter.
const typed = () =>
  [app.state.query, app.state.party && term('party', app.state.party), app.state.source].filter(Boolean).join(' ');
// What a person pinned or muted belongs to the site, also in another recording of it.
const siteName = () => (app.state.page === 'all' || !current() ? '' : host(current().url));
const wanted = () => [typed(), ...pins.hiding(siteName())].filter(Boolean).join(' ');
function togglePin(list, source) {
  pins.toggle(siteName(), list, source);
  app.set({});
}
const isListed = () => layout.isOpen('sources') && innerWidth >= 900;
// The pinned ones and the one that is the filter stand above the view only while their list is closed.
function drawSources(hidden) {
  const now = pins.of(siteName());
  const fill = (box, ...nodes) => {
    box.hidden = !nodes.length;
    morphChildren(box, el('div', {}, ...nodes));
  };
  const muted = now.muted.length ? [mutedButton(now, { toggle: togglePin, hidden })] : [];
  fill($('sources'), ...(isListed() ? [] : [...sourceBar(app, now, { toggle: togglePin }), ...muted]));
  fill($('muted'), ...(isListed() ? muted : []));
}
const timeSaid = () => {
  const { span, range, head } = app.state;
  if (head !== null) return `the time up to t ${since(head, app.start)}`;
  if (span === 'drag') return `t ${range.map((at) => since(at, app.start)).join(' to ')}`;
  return Number(span) ? `the last ${Number(span) / 1000} s` : '';
};
// Which filter an empty table was left empty by. These views have none.
const UNFILTERED = ['Chat', 'Recordings', 'Agents', 'Breakpoints'];
// Diff compares whole runs, whatever time was chosen.
app.narrowed = () =>
  UNFILTERED.includes(app.state.tab)
    ? ''
    : [wanted() && `filter ${wanted()}`, app.state.tab !== 'Diff' && timeSaid()].filter(Boolean).join(', ');
// The recorder's own counter knows the API, thread and world of a call, but not who made it.
const COUNTED = /^\s*(-?(api|cat|pid|worker|world):("[^"]*"|\S+)\s*)*$/;
function countCalls(query, fits, mine, [from, to]) {
  if (!COUNTED.test(query)) return null;
  const out = new Map();
  for (const t of totals) {
    if (!mine(t) || t.at < from - 100 || t.at > to || (query && !fits({ ...t, kind: 'take', how: 'counted' }, 0)))
      continue;
    out.set(t.name, { n: (out.get(t.name)?.n ?? 0) + t.n, group: t.group });
  }
  return out;
}

// Whether an event belongs to the page that is shown.
function isHere() {
  const only = current()?.id;
  if (app.state.page === 'all') return () => true;
  return (i) => (only ? i.page === only : !!opened); // A file can begin after its page did.
}
// The events of that page, see stock.js.
const stockHere = () => stock.of(`${app.state.page} ${current()?.id} ${!!opened}`, isHere());
const setStart = (start) => {
  app.start = start === Infinity ? 0 : start;
};
const isOfWorlds = (query) => /\bworld:/.test(query);
// What a filter leaves of these events. Brave runs scripts of its own in pages, such as its blocker. They are not the
// site's; `world:` shows them.
function passing(list, query) {
  const { start, hasWorlds } = stockHere();
  const worlds = isOfWorlds(query);
  if (!query && !hasWorlds) return list;
  const fits = filterOf(query);
  const from = [start, givenNames(), insides.data, marks.round];
  return passed.of(list, query, from, (i) => (!i.world || worlds) && fits(i, start));
}
function chosenItems() {
  const { span, range, head, tab } = app.state;
  const query = wanted();
  const here = isHere();
  const stored = stockHere();
  const { start, end } = stored;
  // The network and the page are recorded apart, so their records do not arrive in order.
  const mine = ['Trace', 'Network', 'Console'].includes(tab) ? stored.inOrder : stored.items;
  const [from, to] = span === 'drag' ? range : [Number(span) ? Math.max(start, end - span) : start, end];
  putInside(insideOf(query));
  const fits = filterOf(query);
  const other = withoutAnswer(query);
  const worlds = isOfWorlds(query);
  const fitting = passing(mine, query);
  // At a chosen moment the views show what had happened by then. The trace also shows what came after, paler.
  const until = head !== null && tab !== 'Trace' ? Math.min(head, to) : to;
  const isWhole = from <= start && until >= end;
  const inTime = (all) => (isWhole ? all : all.filter((i) => i.at >= from && i.at <= until));
  const list = inTime(fitting);
  // For the numbers on the buttons of Network: what there is beside the code that was chosen.
  app.anyAnswer = other === query ? list : inTime(passing(mine, other));
  const areMuted = pins.of(siteName()).muted.length > 0;
  drawSources(areMuted ? passing(mine, typed()).length - fitting.length : 0);
  setStart(start);
  app.listed = `${app.state.page} ${query}`; // Which events these are
  const whole = span === 0 || span === '0';
  app.counts = countCalls(query, fits, (i) => here(i) && (!i.world || worlds), [
    whole ? 0 : from,
    whole && until === to ? Infinity : until,
  ]);
  drawStrip(fitting, start, end, span === 0 || span === '0' ? null : [from, to]);
  // Why there is nothing: what each part of the filter leaves when it stands alone.
  const alone = () =>
    termsOf(query).map((t) => [
      t.text,
      t.problem ?? count(mine.filter((i) => (!i.world || worlds) && t.fits(i, start) !== t.isNot).length),
    ]);
  return { list, fitting, from, to: Math.max(to, from + 1), start, alone };
}

let charted = {}; // The requests in the chart, and the list they are from, which is the same until something changes
let isCharted = false; // Whether the view that was drawn last has the chart above it
function drawStrip(all, start, end, range) {
  isCharted = true;
  const { head, tab } = app.state;
  // The overview has the same in more detail.
  strip.node.hidden = tab === 'Overview';
  $('head').hidden = head === null;
  if (head !== null) $('head').textContent = `t ${since(head, start)} ×`;
  morphChildren($('stretches'), stretchBar(app, start));
  $('stretches').hidden = !$('stretches').childElementCount;
  $('strip').hidden = !all.length || (strip.node.hidden && head === null && $('stretches').hidden);
  const time = { name: app.listed, from: start, to: Math.max(end, start + 1), range, head };
  const isNetwork = tab === 'Network';
  strip.node.classList.toggle('is-tall', isNetwork);
  if (!isNetwork && tab !== 'Overview') {
    // A press goes to a moment here. In Network it picks the column.
    strip.set({ ...time, items: all, counts: kindCounts, series: KIND_SERIES, what: 'event', isRoot: true, put: goTo });
    return;
  }
  const show = isNetwork ? app.state.show : 'all';
  if (charted.all !== all || charted.show !== show)
    charted = { all, show, items: all.filter((i) => i.kind === 'send' && SHOW[show][1](i)) };
  const requests = { ...time, items: charted.items, series: TYPE_SERIES, what: 'request', isOpen: true };
  if (isNetwork) strip.set({ ...requests, counts: typeCounts[0] });
  else requestChart.set({ ...requests, counts: typeCounts[1] });
}

// One event back or on, among those that pass the filter.
function stepEvent(way) {
  const query = wanted();
  putInside(insideOf(query));
  const all = passing(stockHere().inOrder, query);
  if (!all.length) return;
  const chosen = all.findIndex((i) => i.id === app.state.chosen);
  const now =
    chosen >= 0
      ? chosen
      : app.state.head === null
        ? all.length
        : all.findLastIndex((i) => i.at <= app.state.head) + (way < 0 ? 1 : 0);
  const next = all[Math.max(0, Math.min(all.length - 1, now + way))];
  app.state.head = next.at;
  choose(next.id);
  draw();
}

// The VM that is open, for the place where otherwise the page stands.
function shownVm() {
  if (app.state.tab !== 'VM' || !tracer.meta || current()) return null;
  const { thread, dispatcher } = tracer.now;
  const { script, name, from, to } = tracer.meta.reading.candidates[dispatcher - 1] ?? {};
  const trace = tracer.threads.length > 1 ? ` trace ${thread}/${tracer.threads.length}` : '';
  return {
    text: `${name || '(no name)'} ${script}:${from}${trace} layer 1`,
    title: `Function ${name || '(no name)'}, script ${script}, characters ${from} to ${to}, trace ${thread} of ${tracer.threads.length}, layer 1`,
  };
}
function drawSites() {
  const now = current();
  const vm = shownVm();
  $('site').title = vm?.title ?? '';
  const label = (p) =>
    `${host(p.url)}${new URL(p.url, 'http://x').pathname.slice(0, 40)}${p.private ? ' (private window)' : ''}`;
  const options = [...pages]
    .reverse()
    .map((p) => el('option', { value: p.id, selected: p.id === app.state.page }, label(p)));
  const next = [
    el(
      'option',
      { value: '', selected: !app.state.page },
      vm?.text ?? (now ? label(now) : opened ? 'No page known' : 'No site opened yet'),
    ),
    ...options,
    el('option', { value: 'all', selected: app.state.page === 'all' }, 'All sites'),
  ];
  const same =
    next.length === $('site').options.length &&
    next.every((o, i) => o.text === $('site').options[i].text && o.selected === $('site').options[i].selected);
  if (!same && document.activeElement !== $('site')) $('site').replaceChildren(...next);
}

// What left the computer, and what is new since the last visit. Both look through everything, so they are asked for now
// and then only.
async function look(page, count) {
  if (looked.page === page && looked.count === count) return;
  const early = looked.page === page ? looked.at + 2500 - Date.now() : 0;
  if (early > 0) {
    // Nothing else may happen that would draw the page again.
    again(early);
    return;
  }
  if (looked.page !== page) app.left = app.change = null;
  looked = { page, count, at: Date.now() };
  const [left, visit] = await Promise.all([ask({ ask: 'left', page }), page && ask({ ask: 'visit', page })]);
  if (looked.page !== page) return;
  app.left = Array.isArray(left) ? left : null;
  // What a file shows happened some other time, on whatever computer.
  app.change = visit?.summary && !opened ? visits.note(visit.url, visit.since, visit.summary) : null;
  later(300);
}

// What the filter needs from inside of the requests, as soon as the worker has read it.
function putInside(names) {
  if (!names.length) return;
  insides.want({ ask: 'fields', names }, items.length);
  for (const name of names)
    for (const [id, value] of insides.data?.[name] ?? []) (items[id - 1].inside ??= {})[name] = value;
}

// Every view says a function by the name somebody gave it.
let named = null; // { known, scripts } the names in use were made of
function giveNames() {
  const all = digests.all();
  if (named?.known === names.known && named.scripts === all.length) return;
  named = { known: names.known, scripts: all.length };
  const given = all.flatMap(([script, digest]) =>
    names
      .ofScript(digest)
      .filter((n) => n.kind === 'function')
      .map(({ start, name }) => ({ script, start, name })),
  );
  setGiven(given);
  worker?.postMessage({ given });
  if (wanted()) for (const asked of [stacked, surfaced, backed, found, requestColumns]) asked.forget();
}

async function findScripts(page, count, families) {
  if (sourced.page === page && sourced.count === count && (sourced.families || !families)) return;
  const early = sourced.page === page && (sourced.families || !families) ? sourced.at + 1000 - Date.now() : 0;
  if (early > 0) {
    again(early);
    return;
  }
  const mine = { page, count, families, at: Date.now() };
  sourced = mine;
  const list = await ask({ ask: 'scripts', page, families });
  if (sourced !== mine || !Array.isArray(list)) return;
  app.sources = list;
  mine.isKnown = true;
  later(0);
}

// What the Execution view is about, the way the worker is asked for it.
function about() {
  const { page, span, range, focus } = app.state;
  const [from, until] = span === 'drag' ? range : []; // Not `to`, which is the number of a question
  return {
    page: page === 'all' ? undefined : current()?.id,
    query: wanted(),
    from,
    until,
    ...(focus !== null && { script: focus }),
  };
}
async function findTrace(count) {
  const { how } = app.state;
  const question = JSON.stringify([how, about()]);
  if (app.traced?.question === question && app.traced.count === count) return;
  if (app.traced?.asking === question) return;
  const early = app.traced?.question === question ? app.traced.at + 1500 - Date.now() : 0;
  if (early > 0) {
    again(early);
    return;
  }
  app.traced = { ...app.traced, asking: question };
  const data = await ask({ ask: how, ...about() });
  if (app.traced?.asking !== question) return;
  app.traced = data.error ? null : { how, question, count, data, at: Date.now() };
  later(0);
}

const standing = () => stock.open('pause');
function drawStops() {
  const crashed = stock.open('crash').filter((i) => !app.state.dismissed.includes(i.id));
  const now = standing();
  const next = stepping && now.findLast((i) => i.pid === stepping.pid && i.id !== stepping.from);
  // A page that comes to a stop is shown, unless somebody is looking at something else.
  const fresh = now.findLast((i) => !met.has(i.id));
  for (const i of now) met.add(i.id);
  if (next || (fresh && !app.state.chosen)) {
    stepping = null;
    choose((next ?? fresh).id);
  }
  const replay =
    app.replay && (app.replay.doing || !app.replay.ok) && app.replay.text !== app.state.unreplayed ? app.replay : null;
  $('stopped').hidden = !now.length && !crashed.length && !replay;
  morphChildren(
    $('stopped'),
    el(
      'div',
      {},
      ...now.slice(-3).map((i) =>
        el(
          'div',
          { class: 'bar' },
          el(
            'button',
            { type: 'button', class: 'cut', onclick: () => choose(i.id) },
            el('b', {}, `${host(app.siteOf(i))} paused`),
            ` at ${i.name}`,
          ),
          el('button', { type: 'button', class: 'plain', onclick: () => app.goOn(i.pid), title: 'F8' }, 'Resume'),
          el(
            'button',
            {
              type: 'button',
              class: 'plain',
              onclick: () => app.stepOn(i.pid),
              title: 'F10. Runs to the next recorded API call of this thread',
            },
            'Next call',
          ),
        ),
      ),
      ...crashed
        .slice(-2)
        .map((i) =>
          el(
            'div',
            { class: 'bar' },
            el(
              'button',
              { type: 'button', class: 'cut', onclick: () => choose(i.id) },
              el('b', { class: 'bad' }, `${host(app.siteOf(i))}${i.part ? ' (subframe)' : ''} ${i.name}`),
              i.because && ` ${i.because}`,
            ),
            el(
              'button',
              { type: 'button', class: 'plain', onclick: () => app.set({ dismissed: [...app.state.dismissed, i.id] }) },
              'Dismiss',
            ),
          ),
        ),
      ...(replay
        ? [
            el(
              'div',
              { class: 'bar', 'data-key': 'replay' },
              el(
                'span',
                { class: 'cut', title: replay.text },
                el('b', {}, replay.doing ? 'Replay open in a second window' : 'Replay failed'),
                !replay.doing && ` ${replay.text}`,
              ),
              !replay.doing &&
                el(
                  'button',
                  { type: 'button', class: 'plain', onclick: () => app.set({ unreplayed: replay.text }) },
                  'Dismiss',
                ),
            ),
          ]
        : []),
    ),
  );
}

function drawState() {
  $('back').hidden = !opened;
  $('back').textContent = opened
    ? `${opened[0]}${opened.length > 1 ? ` and ${opened.length - 1} more` : ''} · back to live session`
    : '';
  if (broken || trouble) {
    $('state').textContent = `The recording cannot be read: ${broken || trouble}`;
    return;
  }
  if (!status) return;
  $('keep').hidden = !status.temporary && !status.automatic;
  if (!status.recording) {
    $('state').textContent = 'recorder off';
    return;
  }
  const behind = status.behind > 1e6 ? `  ${bytes(status.behind)} unread` : '';
  const lost = status.problems.length ? `  ${plural(status.problems.length, 'gap')}` : '';
  // Parts are numbered from 1, and only the oldest ones are ever removed.
  const [{ number: first } = { number: 1 }] = status.parts;
  const gone = first > 1 ? '  beginning removed' : '';
  const isKept = status.temporary ? 'temporary' : status.automatic ? 'kept with each session' : 'kept';
  $('state').textContent = `rec ${bytes(status.read)}${behind}${lost}${gone}  ${isKept}`;
  const removed = gone && `The first ${plural(first - 1, 'file')} went to make room`;
  $('state').title = [removed, ...status.problems].filter(Boolean).join('\n');
  // The page then shows the last ordinary site, so it has to say that this is not the one in front.
  if (status.front === 'private') $('state').textContent = 'private tab: not recorded; showing the last recorded page';
}

// Puts a view on the page. What did not change stays the very same element.
function show(...nodes) {
  morphChildren($('view'), nodes);
  fillGrids();
}
const message = (title, text, ...more) =>
  el('div', { class: 'empty', 'data-key': 'empty' }, el('h2', {}, title), el('p', {}, text), ...more);

let carded = ''; // The view and step at the last drawing
let inSight = ''; // With the width
// A drawing that had to wait. It is made up for also in a paused view, which only holds back the site
let isMissed = false;
const makeUp = () => {
  if (isMissed || !app.state.paused) later(0);
};
function draw() {
  nextDraw.cancel();
  // What is marked stands still, whatever a site does. A press or a choice takes the mark away.
  isMissed = held || isMarked();
  if (isMissed) return;
  const began = performance.now();
  drawSites();
  drawState();
  $('state').dataset.recorder = broken || trouble ? 'bad' : status?.recording ? 'on' : 'off';
  drawStops();
  drawAgent();
  if (!$('filter-panel').hidden) filterPanel.follow(app.state.query);
  markView($('tabs'), app.state.tab);
  $('tabs').classList.toggle('folded', layout.isOpen('folded'));
  isCharted = false;
  drawView();
  // Not before: a list at its end would move up when the view is higher for a moment.
  if (!isCharted) $('strip').hidden = true;
  // The card belongs to a value of the step that was in sight.
  const place = `${app.state.tab} ${tracer.now?.part} ${tracer.now?.n}`;
  if (place !== carded) provenance.hide();
  carded = place;
  // A row of choices scrolls when it is too long, and the one that counts is always in sight.
  const choice = `${place} ${app.room}`;
  if (choice !== inSight)
    for (const b of document.querySelectorAll('.chips [aria-pressed="true"]'))
      b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  inSight = choice;
  if (owed.length) payHeights();
  findChosen();
  drawPlace();
  cost = performance.now() - began;
  followAgent();
}

const follow = new FollowAgent();
function followAgent() {
  if (!follow.isOn || opened || !ready) return;
  findScripts(app.state.page === 'all' ? null : current()?.id, items.length, true);
  const target = follow.next({ items, sources: app.sources });
  if (target?.event) choose(target.event);
  else if (target) app.code(target);
}

// Whoever is at the screen always sees that an agent has a hand on the browser, and can end it from every view.
function drawAgent() {
  const { connected, level } = status?.agents ?? {};
  const acts = level === 'ask' || level === 'act';
  $('agent').hidden = !connected;
  if (connected)
    morphChildren(
      $('agent'),
      el(
        'div',
        {},
        el(
          'b',
          { class: 'cut' },
          `agent attached  ${level === 'act' ? 'all sites' : acts ? 'allowed sites' : level === 'structure' ? 'structure only' : 'read only'}`,
        ),
        el(
          'div',
          { class: 'bar' },
          el(
            'button',
            {
              class: 'plain',
              type: 'button',
              'data-agent': 'follow',
              'aria-pressed': String(follow.isOn),
              title: 'Open here what the agent asks about',
              onclick: () => {
                follow.turn(!follow.isOn);
                later(0);
              },
            },
            'Follow',
          ),
          el(
            'button',
            {
              class: 'plain',
              type: 'button',
              'data-agent': 'detach',
              onclick: () => app.setAgents({ ...app.rights(), level: acts ? 'read' : 'off' }),
            },
            'Detach',
          ),
        ),
      ),
    );
}

// A sidebar cannot ask for a file, so it does that in a tab.
const chooseFiles = () => (innerWidth < 900 ? window.open(new URL('#Recordings', location.href)) : $('files').click());

// The recordings in the folder of this browser. Their sites come one after another, because each takes a look into the
// file.
const kept = { list: undefined, sites: new Map(), at: 0 };
async function findKept() {
  if (Date.now() - kept.at < 5000) return;
  kept.at = Date.now();
  kept.list = await keptList();
  later(0);
  for (const recording of kept.list ?? []) {
    if (kept.sites.has(recording.name)) continue;
    kept.sites.set(recording.name, undefined);
    const sites = await ask({ ask: 'firstSites', recording });
    kept.sites.set(recording.name, Array.isArray(sites) ? sites : []);
    later(0);
  }
}

// Tables side by side scroll on their own, everything else with the view.
const scrollerOf = (box) => box.closest('.pane');
// The rows in sight of every table.
function fillGrids(pane = $('view')) {
  for (const box of pane.querySelectorAll('[data-grid]')) {
    const grid = app.grids.get(box.dataset.grid);
    if (box.style.height !== grid.height) box.style.height = grid.height;
    grid.fill(box, scrollerOf(box) ?? pane);
  }
}

async function listRuns() {
  if (runList && runList.count === pages.length) return;
  const count = pages.length;
  runList = { ...runList, runs: runList?.runs ?? [], count };
  takeRuns(await ask({ ask: 'runs' }), count);
}
function takeRuns(answer, count, isNew) {
  if (answer.error) return;
  runList = { ...answer, count };
  // What was chosen stays, unless another recording came.
  if (isNew || !app.state.runs.b) Object.assign(app.state.runs, answer.suggested);
  later(0);
}
async function loadRuns(what) {
  reading = 0;
  compared.forget();
  draw();
  const answer = await ask({ ask: 'loadRuns', ...what });
  reading = undefined;
  if (answer.error && answer.error !== 'Stopped') trouble = answer.error;
  takeRuns(answer, pages.length, true);
}
function drawDiff() {
  listRuns();
  findKept();
  const { a, b, isOther } = app.state.runs;
  if (a && b) compared.want({ ask: 'compareRuns', a, b, isOther, query: wanted() }, isOther ? 0 : items.length);
  const isAsking = reading !== undefined || compared.isAsking;
  const source = { runs: runList?.runs ?? [], other: runList?.other, kept: kept.list, wanted: app.state.runs };
  show(
    ...diffView(app, source, a && b ? compared.data : null, {
      ...app.state.runs,
      isAsking,
      done: reading,
      error: compared.error,
    }),
  );
}
const LEAST = 2; // Letters somebody has to type
function drawSearch() {
  chosenItems(); // Sets the start of time and the strip
  const { text, exact } = app.state.asked;
  const isAsked = text.trim().length >= LEAST;
  const wasAsking = found.isAsking;
  if (isAsked) found.want({ ask: 'search', text, exact, ...about() }, items.length);
  if (found.isAsking && !wasAsking) searched = 0;
  const answer = isAsked ? found.data : null;
  const state = { isAsking: isAsked && found.isAsking, done: searched, error: isAsked ? found.error : '' };
  const isNowhere = answer?.rows.length === 0 && !state.isAsking;
  show(...searchView(app, app.state.asked, answer, state), ...(isNowhere ? untold(text) : []));
}
// Opens the search with what is marked anywhere on this page.
function searchMarked() {
  const text = markedText().trim().split('\n')[0].slice(0, 1000);
  app.search(text ? { text, group: '' } : {});
  draw();
  const field = $('everywhere');
  if (text) field.value = text;
  field.focus();
  field.select();
}

// The list beside the view. It is about the whole page: what passes the filter would change it under the pointer.
const NO_STACKS = { functions: [], scripts: [] };
function drawNavigator() {
  const isOpen = isListed();
  $('nav').hidden = !isOpen;
  $('naved').setAttribute('aria-pressed', String(layout.isOpen('sources')));
  if (!isOpen || !ready) return;
  const page = app.state.page === 'all' ? undefined : current()?.id;
  findScripts(app.state.page === 'all' ? null : page, items.length, true); // As the views ask, or each throws away the answer of the other
  listed.want({ ask: 'stacked', page }, items.length);
  const { unfolded, search, source, tab } = app.state;
  const { around } = code.view;
  const turn = (key) => {
    const next = new Set(unfolded);
    if (!next.delete(key)) next.add(key);
    app.set({ unfolded: next });
  };
  const rows = sourceRows({
    pinned: pins.of(siteName()).pinned,
    hosts: fileTree.of(page, [stockHere().items, app.sources], filesOf),
    scripts: scriptList.of(page, [app.sources, listed.data ?? NO_STACKS], scriptsOf),
    turned: unfolded,
    find: search,
  });
  const chosen = {
    source,
    id: app.state.chosen,
    ...(tab === 'Code' && { script: app.state.code, function: around?.from }),
  };
  morphChildren(
    $('nav'),
    el(
      'div',
      {},
      el('input', {
        type: 'search',
        'data-key': 'find',
        placeholder: 'Find host, file, script, function',
        title: 'Key g',
        'aria-label': 'Find a source',
        spellcheck: 'false',
        autocomplete: 'off',
        oninput: (e) => app.set({ search: e.target.value }),
      }),
      sourceList(app, { rows, chosen, turn, unpin: (one) => togglePin('pinned', one) }),
    ),
  );
  const rowAt = (e) => rows.find((r) => r.key === e.target.closest('[data-nav]')?.dataset.nav);
  $('nav').onclick = (e) => {
    const row = !e.target.closest('button') && rowAt(e);
    if (!row) return;
    if (row.type === 'part' || row.type === 'folder') turn(row.key);
    else if (row.type === 'host' || row.type === 'pin') onlySource(termFor(sourceOf(row)));
    else if (row.type === 'file' && row.script === undefined) choose(row.ids.at(-1));
    else if (row.type === 'file') app.code({ script: row.script });
    else app.code(row.type === 'script' ? { script: row.id } : { ...row.who, offset: row.who.range?.[0] });
  };
  $('nav').oncontextmenu = (e) => {
    const row = rowAt(e);
    const one = row && sourceOf(row);
    if (!one) return;
    e.preventDefault();
    sourceMenu(pins.of(siteName()), [one], { toggle: togglePin, x: e.clientX, y: e.clientY });
  };
  fillGrids($('nav'));
}
// A second press on the same one shows all of them again. A view that no filter changes gives way to one it does.
function onlySource(words) {
  if (['Code', 'Bytes', ...UNFILTERED].includes(app.state.tab)) app.open('Network');
  app.set({ source: app.state.source === words ? '' : words });
}

// A part of the filter that cannot be understood is marked and not used.
const ABOUT_FILTER = $('find').title;
function markFilter() {
  const problems = termsOf(app.state.query)
    .filter((t) => t.problem)
    .map((t) => `${t.text} is not used: ${t.problem}`);
  $('find').setAttribute('aria-invalid', String(problems.length > 0));
  $('find').title = problems.join('\n') || ABOUT_FILTER;
}

const OWN_EVENTS = ['Agents', 'Breakpoints']; // They show events without the filter and the time that are chosen
function drawView() {
  markFilter();
  const view = $('view');
  app.room = view.clientWidth;
  app.grids.clear();
  $('dock').hidden = !docked();
  $('docked').setAttribute('aria-pressed', String(layout.isOpen('dock')));
  drawNavigator();
  if (refused) {
    show(message(refused.name, refused.why));
    return;
  }
  const { tab, page } = app.state;
  if (ready && OWN_EVENTS.includes(tab)) {
    setStart(stockHere().start);
  }
  if (tab === 'Recordings') {
    findKept();
    const choose = el('button', { class: 'plain', type: 'button', onclick: chooseFiles }, 'Choose files');
    show(
      el(
        'div',
        { class: 'toolbar' },
        el('span', { class: 'cut soft' }, '.c1rec files: choose or drop all parts of one session'),
        choose,
      ),
      ...(status?.settings
        ? [el('div', { class: 'blocks one', 'data-key': 'settings' }, ...settingsView(app, status.settings))]
        : []),
      kept.list
        ? keptTable(app, kept.list, (name) => kept.sites.get(name))
        : message('Kept recordings', 'In "C1 recordings" in the profile folder. This browser cannot list them.'),
    );
    return;
  }
  if (tab === 'Agents') {
    if (!checked && status?.agents) {
      checked = true;
      if (!status.claude) app.connect('check');
    }
    show(
      status?.agents
        ? agents(app, status.agents, { claude: status.claude, did: items.filter((i) => i?.kind === 'agent') })
        : message('Agents', opened ? 'Only in the live session.' : ''),
    );
    return;
  }
  if (tab === 'Chat') {
    chat ??= new ChatView(app);
    if (chat.node.parentNode !== view) {
      show(chat.node);
      chat.back();
    }
    chat.draw(!!status?.talk);
    return;
  }
  if (tab === 'Diff' && ready) {
    drawDiff();
    return;
  }
  if (tab === 'Search' && ready) {
    drawSearch();
    return;
  }
  if (tab === 'Bytes') {
    bytesTool ??= new BytesView(app);
    // An element that is taken out and put back loses its height and the keyboard.
    if (bytesTool.node.parentNode !== view) show(bytesTool.node);
    return;
  }
  if (tab === 'Breakpoints') {
    show(breakpoints(app, items.filter(Boolean)));
    return;
  }
  if (!ready) {
    if (broken) {
      show(message('The recording cannot be read', broken));
      return;
    }
    const silent = status ? 0 : Date.now() - begun;
    later(1000);
    const read = status?.read ?? 0;
    const whole = read + (status?.behind ?? 0);
    show(
      message(
        'Loading recording',
        whole
          ? `${bytes(read)} / ${bytes(whole)}`
          : silent > PATIENCE
            ? `No answer from worker.js for ${Math.round(silent / 1000)} s`
            : '',
        el('div', { class: 'progress' }, el('i', { width: `${whole ? (read / whole) * 100 : 0}%` })),
      ),
    );
    return;
  }
  if (tab === 'VM') {
    tracer.want(view.clientWidth);
    names.want();
    show(tracerView(app, tracer));
    const box = view.querySelector('.course');
    if (box && course.node.parentNode !== box) box.append(course.node);
    course.draw();
    hangFlow(app, tracer, view.querySelector('.flow-box'));
    followStep();
    return;
  }
  names.want();
  if (marks.refresh(items) && /\bmark:/.test(wanted()))
    for (const asked of [stacked, surfaced, backed, found, requestColumns]) asked.forget();
  if (names.hasFunctions || (tab === 'Scripts' && marks.hasScripts))
    digests.wantAll(items.length).then((isNew) => isNew && later(0));
  giveNames();
  const { list, fitting, from, to, alone } = chosenItems();
  app.time = { from, to };
  if (tab === 'Code') {
    findScripts(page === 'all' ? null : current()?.id, items.length, true);
    app.state.code ??= busiest();
    if (app.state.code === undefined && sourced.isKnown && !app.sources.length) {
      show(nothing('No scripts'));
      return;
    }
    show(el('div', { class: 'whole code-tab', 'data-own': true, 'data-key': 'code' }));
    code.draw(view.querySelector('.code-tab'), app.state.code);
    return;
  }
  if (!list.length) {
    const why = fitting.length
      ? `${count(fitting.length)} fit the filter, none in ${timeSaid()}`
      : wanted()
        ? 'Events that fit each part of the filter alone'
        : 'This page has none yet.';
    const parts = fitting.length ? [] : alone();
    const rows = el('dl', {}, ...parts.flatMap(([text, n]) => [el('dt', {}, text), el('dd', {}, n)]));
    show(nothing('No events', why, parts.length > 0 && rows), ...untold());
    return;
  }
  const only = page === 'all' ? null : current()?.id;
  if (['Overview', 'Scripts', 'Execution'].includes(tab)) findScripts(only, items.length, tab === 'Scripts');
  if (tab === 'Execution') findTrace(items.length);
  if (tab === 'API') {
    ended.want({ ask: 'ends', page: only }, items.length);
    app.ends = ended.data?.ends;
  }
  if (tab === 'Network') requestColumns.want(about(), items.length);
  if (tab === 'Overview') {
    backed.want({ ask: 'behind', ...about() }, items.length);
    blinded.want({ ask: 'blind', page: only }, items.length);
  }
  if (tab === 'Fingerprint') surfaced.want({ ask: 'surfaces', ...about() }, items.length);
  const atEnd = listEnd.isThere;
  show(
    {
      Overview: overview,
      Network: network,
      API: apis,
      Scripts: scripts,
      Execution: execution,
      Trace: trace,
      Console: consoleLines,
      Timeline: () => timeline(app, list, { from, to }),
      Fingerprint: () => fingerprint(app, surfaced),
    }[tab](app, list),
  );
  if (tab === 'Fingerprint') hangPictures(app, view.querySelector('.pictures'), surfaced.data?.pictures ?? []);
  if (tab === 'Execution') hangGraph(app, view.querySelector('.graph-box'));
  // Somebody at the end of a list follows it.
  if (atEnd && ['Trace', 'Network', 'Console'].includes(tab)) listEnd.follow();
  if (tab === 'Trace' && app.state.head !== seen)
    reveal(
      'trace',
      Math.max(
        0,
        app.grids.get('trace').rows.findLastIndex((r) => r.at <= app.state.head),
      ),
    );
  seen = app.state.head;
  if (tab === 'Overview') {
    const box = view.querySelector('.request-time');
    if (box && requestChart.node.parentNode !== box) box.append(requestChart.node);
    look(only, items.length);
  }
}

// What an empty view can say: nothing was opened yet, or only the steps of a VM are there, or `why`.
function nothing(title, why = '', ...more) {
  if (!status?.stepBytes || items.length)
    return message(title, opened || pages.length ? why : 'Open a site to record it.', ...more);
  const toSteps = el('button', { type: 'button', class: 'plain', onclick: () => app.open('VM') }, 'VM');
  return message(title, `Only steps of V8, ${bytes(status.stepBytes)}`, toSteps);
}
// What could hide an answer that is not there. APIs with `text` in their name come first.
function untold(text) {
  blinded.want({ ask: 'blind', page: about().page, text }, items.length);
  const table = blindBlock(app, app.blind, block, app.room);
  return table ? [el('div', { class: 'blocks one', 'data-key': 'blind' }, table)] : [];
}

function choose(id) {
  const box = $('detail');
  leave();
  shown = id ? { name: say(items[id - 1]), open: () => choose(id) } : null;
  app.state.chosen = id;
  box.hidden = !id;
  arranged();
  if (id) lose();
  else later(0); // Its row is no longer the chosen one
  if (id && docked() && !items[id - 1]?.who) code.follow();
  if (id) detail(box, items[id - 1], { app, ask, choose, item: (id) => items[id - 1], close: () => choose(null) });
  arrive();
}

// What a row leads to: an event, a script, an API, or a view with a filter.
function openRow({
  id,
  script,
  api,
  query,
  function: name,
  row,
  stack,
  kept: wanted,
  code: place,
  run,
  address,
  slot,
  role,
  opcode,
  dispatcher,
  sent,
  vmPart,
}) {
  if (id) choose(Number(id));
  else if (script) app.script(/^\d+$/.test(script) ? Number(script) : script);
  else if (api) app.api(api);
  else if (name) app.function(name, row);
  else if (stack) app.stack(stack);
  else if (run) app.runRow(Number(run));
  else if (vmPart) tracer.set({ part: vmPart });
  else if (address) tracer.goAddress(Number(address));
  else if (slot) app.vmValue(slot);
  else if (role) tracer.set({ role });
  else if (opcode) tracer.set({ opcode });
  else if (dispatcher) tracer.set({ dispatcher: Number(dispatcher), choices: {}, n: 0, opcode: '' });
  else if (sent) openSent(Number(sent));
  else if (place) {
    const [id, offset] = place.split(':').map(Number);
    app.code({ script: id, offset });
  } else if (wanted)
    read(
      null,
      kept.list.find((r) => r.name === wanted),
    );
  else if (query) app.open(query.slice(0, query.indexOf(' ')), query.slice(query.indexOf(' ') + 1));
}
// What the VM gave the browser: the step that did it, and where that value came from.
function openSent(k) {
  const { step: n, argument } = tracer.sent.data.sent[k];
  if (n === null) return;
  tracer.go(n);
  app.vmValue(`argument${argument + 1}`, n);
}
// The instruction and the line of the step are in sight after the step changed.
let stoodAt;
function followStep() {
  const { n, address } = tracer.moment.data ?? {};
  const key = `${tracer.now.part} ${n} ${address} ${!!tracer.program.data}`;
  if (stoodAt === key) return;
  stoodAt = key;
  if (turnedAt > pressedAt || owed.length) return;
  for (const name of ['vm-program', 'vm-code']) {
    const at = app.grids.get(name)?.rows.findIndex((r, k) => app.grids.get(name).attributes(r, k).chosen) ?? -1;
    if (at >= 0) reveal(name, at);
  }
}
// Scrolls just so far that this row of a table is in sight, and not at all when it is: a list does not move below the
// pointer because somebody pressed a row. One from far below comes to the middle.
function reveal(name, row) {
  const box = $('view').querySelector(`[data-grid="${name}"]`);
  const view = scrollerOf(box) ?? $('view');
  const above = view.getBoundingClientRect().top;
  const top = box.getBoundingClientRect().top - above + row * ROW;
  const head = box.parentNode.querySelector('.head'); // It lies over the rows that were scrolled below it
  const from = head ? head.getBoundingClientRect().bottom - above : 0;
  const below = top + ROW - view.clientHeight;
  if (top < from) view.scrollTop += top - from;
  else if (below > ROW) view.scrollTop += top - view.clientHeight / 2;
  else if (below > 0) view.scrollTop += below;
}
// The chosen row is in sight after it was chosen and after the room for the table changed, but not again while somebody
// scrolls.
let isLost = false;
let lostAt = 0;
let pressedAt = 0;
let turnedAt = 0; // When somebody turned the wheel over the view
const act = () => {
  pressedAt = performance.now();
  owed = [];
};
addEventListener('pointerdown', act, true);
addEventListener('keydown', act, true);
$('view').addEventListener(
  'wheel',
  (e) => {
    if (e.defaultPrevented) return; // The graph and the course of a VM take it for themselves
    turnedAt = performance.now();
    owed = [];
  },
  { passive: true },
);
const lose = () => {
  isLost = true;
  lostAt = performance.now();
  later(0);
};
// The tables of the view. The one of the sources is beside it.
const inView = () => [...app.grids].filter(([name]) => $('view').querySelector(`[data-grid="${name}"]`));
function findChosen() {
  if (!isLost) return;
  isLost = false;
  if (turnedAt > lostAt) return;
  for (const [name, { rows, attributes }] of inView()) {
    const at = chosenIn(rows, attributes);
    if (at >= 0) {
      placed = at;
      return reveal(name, at);
    }
  }
}
// The last line says which row of the table is chosen, and how many there are. A long table is not searched at each
// drawing: there the row stays where it was found, or is not named.
const LONG = 20_000;
let placed = -1;
const isChosen = (row, attributes) => !!row && !!attributes?.(row)?.chosen;
// Where the chosen row is, or -1. It is looked for first where it was the last time.
const chosenIn = (rows, attributes) =>
  isChosen(rows[placed], attributes) ? placed : rows.findIndex((r) => isChosen(r, attributes));
function drawPlace() {
  const [table, other] = $('view').querySelectorAll('[data-grid]'); // Of several none is the one that is meant
  const { rows, attributes } = (!other && app.grids.get(table?.dataset.grid)) || {};
  if (rows) placed = rows.length < LONG || isChosen(rows[placed], attributes) ? chosenIn(rows, attributes) : -1;
  $('place').textContent = rows
    ? placed < 0
      ? plural(rows.length, 'row')
      : `row ${count(placed + 1)} of ${count(rows.length)}`
    : '';
}
// Up and down go through the table the chosen row is in.
function step(by) {
  const tables = inView();
  for (const [name, { rows, attributes }] of tables) {
    const at = chosenIn(rows, attributes);
    if (at < 0 && tables.length > 1) continue;
    const next = Math.max(0, Math.min(rows.length - 1, at + by));
    if (!rows.length || next === at) return;
    const { chosen, ...data } = attributes?.(rows[next]) ?? {};
    openRow(Object.fromEntries(Object.entries(data).map(([k, v]) => [k.replace('data-', ''), String(v)])));
    reveal(name, next);
    return;
  }
}

const fold = () => {
  layout.open('folded', !layout.isOpen('folded'));
  draw();
};
$('tabs').append(...rail({ open: (t) => app.open(t), fold }));
// With Ctrl or the middle button a view or a row opens in a tab of its own: a new one is made, and the click acts
// there.
const LEADS = '#tabs [role=group] button, #view .row';
addEventListener(
  'click',
  (e) => {
    if ((e.ctrlKey || e.metaKey) && e.target.closest(LEADS)) openTab();
  },
  true,
);
addEventListener('mousedown', (e) => {
  if (e.button === 1 && e.target.closest(LEADS)) e.preventDefault(); // Else the page begins to scroll
});
addEventListener('auxclick', (e) => {
  if (e.button !== 1 || !e.target.closest(LEADS)) return;
  openTab();
  e.target.click();
});
// What a row comes from can be pinned or muted.
// `sources`: what the thing comes from, which can be pinned or muted.
async function markMenu(thing, { clientX: x, clientY: y }, sources = []) {
  sourceMenu(pins.of(siteName()), sources, { toggle: togglePin, x, y, first: await marks.form(thing, hideMenu) });
}
$('view').addEventListener('contextmenu', (e) => {
  const { id, script, mark } = e.target.closest('.row')?.dataset ?? {};
  const found = id
    ? sourcesOf(items[id - 1])
    : script
      ? sourcesOf({ who: { url: app.sources.find((s) => String(s.id) === script)?.url } })
      : [];
  const isScript = /^\d+$/.test(script);
  const thing =
    mark === undefined ? null : id ? items[id - 1] : isScript ? { script: Number(script), url: found[0]?.value } : null;
  if ((!found.length && !thing) || isMarked()) return;
  e.preventDefault();
  if (thing) markMenu(thing, e, found);
  else sourceMenu(pins.of(siteName()), found, { toggle: togglePin, x: e.clientX, y: e.clientY });
});
// An address inside a text: what was asked there, unless the text leads to what was recorded with it. C1 never opens
// the site by itself.
document.addEventListener('click', (e) => {
  const { link } = e.target.closest('[data-link]:not([data-id], [data-at], [data-call])')?.dataset ?? {};
  if (link && !hasMarked(e)) app.open('Network', `url:${link.replace(/#.*/s, '')}`);
});
$('view').onclick = (e) => {
  // Text that was just marked is meant for copying.
  if (hasMarked(e)) return;
  const row = e.target.closest('[data-query], .row'); // A number in a row can lead to a filter of its own
  if (row) openRow(row.dataset);
};
// How the value under the pointer was made: one the VM held, or one it gave to the browser.
$('view').addEventListener('pointerover', (e) => {
  const row = e.target.closest('.row');
  const { slot, sent } = row?.dataset ?? {};
  const given = sent && tracer.sent.data?.sent[sent];
  const value = given
    ? given.step !== null && { slot: `argument${given.argument + 1}`, n: given.step }
    : slot && { slot, n: tracer.now.n };
  if (value) provenance.point({ ...value, title: row.firstElementChild.textContent }, { x: e.clientX, y: e.clientY });
  else provenance.hide();
});
$('view').addEventListener('pointerleave', () => provenance.hide());
addEventListener('pointerdown', () => provenance.hide());
addEventListener('resize', () => provenance.hide());
// Scrolling does not bubble, so the panes are heard on the way down.
$('view').addEventListener('scroll', () => fillGrids(), true);
$('nav').onscroll = () => fillGrids($('nav'));
$('view').onpointerdown = () => {
  held = true;
};
// The click comes right after the button is let go, and has to find what was pressed.
listenForMarks();
document.addEventListener('selectionchange', () => {
  if (!isMarked()) makeUp();
});
const release = () =>
  setTimeout(() => {
    held = false;
    makeUp();
  }, 30);
onpointerup = release;
onpointercancel = release;
$('site').onchange = (e) => app.set({ page: e.target.value || null, source: '' });
$('span').onchange = (e) => app.set({ span: e.target.value, head: null });
$('party').append(
  el('option', { value: '' }, 'All parties'),
  ...Object.entries(PARTIES).map(([k, name]) => el('option', { value: k }, name)),
);
$('party').onchange = (e) => app.set({ party: e.target.value });
$('find').oninput = (e) => {
  isLost = !!app.state.chosen;
  app.set({ query: e.target.value, picked: false });
};
$('filter-panel').append(filterPanel.node);
$('rowed').onclick = () => {
  const isOpen = $('filter-panel').hidden;
  $('filter-panel').hidden = !isOpen;
  $('rowed').setAttribute('aria-pressed', String(isOpen));
  if (isOpen) filterPanel.follow(app.state.query);
};
$('pause').onclick = () => {
  app.state.paused = !app.state.paused;
  $('pause').setAttribute('aria-pressed', String(app.state.paused));
  $('pause').title = app.state.paused ? 'Resume view' : 'Freeze view (recording continues)';
  $('pause').setAttribute('aria-label', app.state.paused ? 'Resume' : 'Pause');
  draw(); // Also for a pause: a drawing that was planned before it would come in the middle of it
};
// --- The box that goes everywhere
const press = (id) => () => $(id).click();
const ACTIONS = [
  ['Pause or resume the view', '', press('pause')],
  ['New tab from here', 't', () => openTab()],
  ['Close the tab', 'x', () => closeTab()],
  ['Code pane', 'c', press('docked')],
  ['Sources', 'b', () => showNavigator(!layout.isOpen('sources'))],
  ['List of views: icons or names', 'm', () => fold()],
  ['Request below or beside the list', '', () => app.arrange()],
  ['Filter', '/', () => $('find').focus()],
  [
    'Clear filter and time',
    '',
    () => {
      $('find').value = '';
      $('party').value = '';
      $('span').value = '0';
      app.set({ query: '', party: '', source: '', span: 0, range: null, head: null });
    },
  ],
  ['Search the recording', 'Ctrl+Shift+F', () => searchMarked()],
  ['Marked text to Bytes', '', () => app.takeApart(markedText())],
  ['Open recording files', '', () => chooseFiles()],
  ['Open in a tab', '', press('full')],
].map(([name, about, run]) => ({ name, about, run }));
const FROM_RECORDING = {
  request: (row) => choose(row.id),
  cookie: (row) => choose(row.id),
  API: (row) => app.api(row.name),
  script: (row) => app.script(row.id),
  function: (row) => app.code({ script: row.id, offset: row.offset }),
};
const palette = new Palette({
  find: (text) => ask({ ask: 'names', text, page: app.state.page === 'all' ? undefined : current()?.id }),
  open: (kind, row) => FROM_RECORDING[kind](row),
  where: () => (app.state.page === 'all' || !current() ? '' : host(current().url)),
  own: () => [
    {
      kind: 'Last places',
      isFirst: true,
      rows: tabs.trail.last().map(({ place, way }) => ({
        name: place.said,
        about: [place.said === place.tab ? '' : place.tab, place.query].filter(Boolean).join('  '),
        run: () => turn(way),
      })),
    },
    {
      kind: 'Views',
      isFirst: true,
      rows: VIEWS.map((tab, n) => ({ name: tab, about: n < 9 ? String(n + 1) : '', run: () => app.open(tab) })),
    },
    { kind: 'Actions', isFirst: true, rows: ACTIONS },
    {
      kind: 'Opcodes',
      rows: opcodesByName(app, tracer).map(({ opcode, ...row }) => ({
        ...row,
        run: () => {
          app.open('VM');
          tracer.set({ part: 'opcodes', opcode });
        },
      })),
    },
    {
      kind: 'Sites',
      rows: [...pages].reverse().map((p) => ({
        name: host(p.url),
        about: `${p.url}${p.private ? '  private window' : ''}`,
        run: () => app.set({ page: p.id }),
      })),
    },
  ],
});
document.body.append(palette.node);
$('anywhere').onclick = () => palette.show();
$('turn-back').onclick = () => turn(-1);
$('turn-on').onclick = () => turn(1);
$('docked').onclick = () => app.setDock(!layout.isOpen('dock'));
const showNavigator = (isOpen) => {
  layout.open('sources', isOpen);
  draw();
};
$('naved').onclick = () => showNavigator(!layout.isOpen('sources'));
$('head').onclick = () => app.set({ head: null });
$('keep').onclick = async () => {
  await request('keep');
  status.temporary = status.automatic = false;
  drawState();
};
// A source map belongs to a script of what is shown, a recording is shown in its place.
async function readFiles(files) {
  const maps = files.filter((f) => /\.map$/i.test(f.name));
  if (maps.length < files.length) read(files.filter((f) => !maps.includes(f)));
  for (const f of maps)
    try {
      await code.openReadable(await f.text());
    } catch (e) {
      refused = { name: f.name, why: e.message };
      draw();
    }
}
$('files').onchange = (e) => {
  if (e.target.files.length) readFiles([...e.target.files]);
  e.target.value = '';
};
$('other').onchange = (e) => {
  if (e.target.files.length) loadRuns({ files: [...e.target.files] });
  e.target.value = '';
};
$('back').onclick = () => read(null);
ondragover = (e) => e.preventDefault();
ondrop = (e) => {
  e.preventDefault();
  if (e.dataTransfer.files.length) readFiles([...e.dataTransfer.files]);
};
$('full').onclick = () => window.open(location.href);
$('full').hidden = innerWidth >= 900;
menuCloses();
const VM_KEYS = {
  ',': () => tracer.go(tracer.now.n - 1, true),
  '.': () => tracer.go(tracer.now.n + 1, true),
  '<': () => tracer.goSame(-1),
  '>': () => tracer.goSame(1),
};
const CODE_KEYS = { n: (v) => v.stepMark(1), p: (v) => v.stepMark(-1) };
onkeydown = (e) => {
  if (e.key === 'Escape') {
    if (document.activeElement === $('find')) $('find').blur();
    else if ($('detail').hidden && app.state.head !== null) app.set({ head: null });
    else if ($('detail').hidden && app.state.span === 'drag') {
      $('span').value = '0';
      app.set({ span: 0, range: null });
    } else choose(null);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    palette.show();
    return;
  }
  if (palette.node.open) return;
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    searchMarked();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'f' && app.state.tab === 'Code') {
    e.preventDefault();
    code.focusSearch();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  const way = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
  const stands = /^F(8|10)$/.test(e.key) && standing().at(-1);
  if (way) step(way);
  else if (stands) app[e.key === 'F8' ? 'goOn' : 'stepOn'](stands.pid);
  else if (app.state.tab === 'VM' && VM_KEYS[e.key]) VM_KEYS[e.key]();
  else if (e.key === '.' || e.key === ',') stepEvent(e.key === '.' ? 1 : -1);
  else if (e.key === '/') $('find').focus();
  else if (e.key === 'c') app.setDock(!layout.isOpen('dock'));
  else if (e.key === 'b') showNavigator(!layout.isOpen('sources'));
  else if (e.key === 'g') {
    showNavigator(true);
    $('nav').querySelector('input')?.focus();
  } else if (app.state.tab === 'Code' && CODE_KEYS[e.key]) CODE_KEYS[e.key](code.view);
  else if (e.key === '[') turn(-1);
  else if (e.key === ']') turn(1);
  else if (e.key === 'm') fold();
  else if (e.key === 't') openTab();
  else if (e.key === 'x') closeTab();
  else if (VIEWS[e.key - 1]) app.open(VIEWS[e.key - 1]);
  else return;
  e.preventDefault();
};
layout.apply();
const EDGES = { split: 'aside', 'dock-edge': 'dock', 'below-edge': 'below', 'nav-edge': 'sources' };
for (const [id, name] of Object.entries(EDGES)) layout.edge($(id), () => name);
addEventListener('resize', () => {
  layout.apply();
  arranged();
});
let high = 0; // Of the view, when it was last looked at
watchSize($('view'), () => {
  const { clientWidth, clientHeight } = $('view');
  if (clientHeight < high && app.state.chosen) lose();
  else if (clientWidth !== app.room) later(0);
  high = clientHeight;
});
matchMedia('(prefers-color-scheme: dark)').onchange = draw;
window.c1 = { choose, clock, read }; // For tests
// Opened on the page for files, it still reads the session, in case somebody goes back.
const first = app.state.tab;
read(null);
if (first === 'Recordings') app.open(first);
