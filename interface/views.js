// The views. Each gets the items that pass the filters and gives back elements; the rows are all made by grid.js.
import { behindBlocks } from './behind-view.js';
import { blindBlock } from './blind-view.js';
import { answerChoices } from './answer-filter.js';
import { callsIn, callsOf, failuresIn, isFailed } from './counts.js';
import { differentAnswers, groupOf, tally } from './event-groups.js';
import { only } from './filter.js';
import { barred, grid } from './grid.js';
import { markColumn, markOf } from './mark-menu.js';
import { answers, durations, ranked, timesOf, timesSaid, typeKey } from './overview-charts.js';
import { mostTelling, PARTIES } from './parties.js';
import { SHOW, choicesOf } from './request-kinds.js';
import { ON, matches, stopRule } from './rules.js';
import { MOST_NAMES } from './visits.js';
import {
  KINDS,
  OTHER_KINDS,
  answerOf,
  bytes,
  clock,
  count,
  el,
  errorOf,
  file,
  fnOf,
  host,
  millis,
  opOf,
  plural,
  reading,
  codeName,
  nameAndPlace,
  resultOf,
  since,
  shortError,
  spot,
  targetOf,
} from './format.js';

const sum = (list, of) => list.reduce((n, i) => n + (of(i) ?? 0), 0);
const maximum = (rows, of) => rows.reduce((n, r) => Math.max(n, of(r)), 0) || 1;
// Its own name first: in a narrow column the end of a long address is what tells two apart.
const inOne = (parts) => parts.filter(Boolean).join('  ');
const inTwo = (words) => {
  const at = words.indexOf('  ');
  return at < 0 ? words : el('span', {}, words.slice(0, at), el('span', { class: 'soft' }, words.slice(at)));
};
// A host without room loses its front, as its end says whose it is. The line runs from the right, its name does not.
const cutInFront = (name) => {
  const node = el('span', { class: 'cut' }, el('bdi', { dir: 'ltr' }, name));
  Object.assign(node.style, { display: 'block', direction: 'rtl', textAlign: 'left' });
  return node;
};
// With what was asked for, because that is often all that differs.
const requestName = (url, isAlone) => {
  const [name, from] = nameAndPlace(url);
  const asked = /^https?:/.test(url) ? (URL.parse(url)?.search.slice(0, 300) ?? '') : '';
  return isAlone ? `${name}${asked}` : inOne([`${name}${asked}`, from]);
};
const narrow = (app) => app.room < 500;
const LETTER = 7; // No letter of a table is wider
const belowOf = (node) => {
  const { left: x, bottom } = node.getBoundingClientRect();
  return { x, y: bottom + 2 };
};
const button = (text, onclick, more = {}) => el('button', { class: 'plain', type: 'button', onclick, ...more }, text);
const itemRow = (app) => (i) => ({ 'data-id': i.id, chosen: app.state.chosen === i.id });
// A row that is one event and can be marked, and not a group that leads to its last one.
const eventRow = (app) => (i) => ({ ...itemRow(app)(i), 'data-mark': markOf(app.marks.of(i)) });

// One line above a table: a choice, numbers, and what can be done with all rows.
export function viewBar(app, name, choices, facts, ...more) {
  const inSight = (e) => e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center' });
  return el(
    'div',
    { class: 'toolbar', 'data-key': 'toolbar' },
    choices &&
      el(
        'div',
        { class: 'chips', role: 'group' },
        ...choices.map((choice) => {
          if (!choice) return el('span', { class: 'between soft', role: 'separator' }, '|');
          const [title, on, choose, n] = choice;
          return el(
            'button',
            { type: 'button', 'aria-pressed': String(on), onfocus: inSight, onclick: choose },
            title,
            n !== undefined && el('span', { class: 'soft' }, ` ${typeof n === 'number' ? count(n) : n}`),
          );
        }),
      ),
    el('span', { class: 'facts cut soft', title: facts }, facts),
    ...more.filter(Boolean),
    name &&
      button('', (e) => app.chooseColumns(name, belowOf(e.target)), {
        class: 'icon columns',
        'aria-label': 'Columns',
        'aria-haspopup': 'menu',
        title: 'Columns, and the rows as JSONL or TSV',
      }),
  );
}
export const block = (title, note, ...children) =>
  el(
    'section',
    { class: 'block', 'data-key': title },
    el('header', {}, el('h2', {}, title), el('span', { class: 'soft' }, note)),
    ...children,
  );

// --- Columns that more than one table has
const T = (app) => ({
  key: 't',
  title: 't (s)',
  width: narrow(app) ? '44px' : '76px',
  num: true,
  soft: true,
  value: (i) => i.at,
  text: (i) => since(i.at, app.start, narrow(app) ? 2 : 4),
});
const CALLER = { key: 'fn', title: 'Function', width: 'minmax(0, 110px)', from: 900, value: (i) => fnOf(i.who) };
const AT = {
  key: 'src',
  title: 'Location',
  width: 'minmax(0, 190px)',
  from: 700,
  soft: true,
  value: (i) => spot(i.who),
};
const WHERE = [
  {
    key: 'clock',
    title: 'Clock',
    width: '96px',
    soft: true,
    extra: true,
    value: (i) => i.at,
    text: (i) => clock(i.at),
  },
  {
    key: 'depth',
    title: 'Depth',
    about: 'Functions on the stack',
    width: '48px',
    num: true,
    soft: true,
    extra: true,
    value: (i) => i.stack?.length || null,
    text: (i) => i.stack?.length || '',
  },
  {
    key: 'entry',
    title: 'Entry',
    about: 'Outermost function on the stack',
    width: 'minmax(0, 1fr)',
    soft: true,
    extra: true,
    value: (i) => (i.stack?.length ? `${fnOf(i.stack.at(-1))} ${spot(i.stack.at(-1))}` : ''),
  },
  { key: 'task', title: 'Task', width: '96px', soft: true, extra: true, value: (i) => i.task ?? '' },
  {
    key: 'worker',
    title: 'Worker',
    width: 'minmax(0, 120px)',
    soft: true,
    extra: true,
    value: (i) => (i.worker ? file(i.worker) : ''),
  },
];
const N = { key: 'n', title: 'Calls', width: '58px', num: true, value: (r) => r.calls, text: (r) => count(r.calls) };
// The engine counts every call of an API, but looks at the caller only so often. What is known of single callers is
// therefore a least number.
const ATLEAST =
  'Recorded calls with their caller. A repeat is written the 1st, 2nd, 4th, 8th time, and after 2,000 calls of an API on a thread only its total goes on';
const atLeast = (r) => `≥${count(r.calls)}`;
const EVERY = {
  ...N,
  about:
    'The counter of the engine when it was last written: at the 1st, 2nd, 4th, 8th call, so the true number is less than twice this',
  width: '70px',
  text: atLeast,
};
const total = (rows) => ({ calls: sum(rows, (r) => r.calls) });

// Listening for the page's own events and packing say nothing about the visitor, so they come last.
const LAST = ['Page events', 'Page building', 'Packing'];
const INTO =
  'Hosts, cookies, messages, modules and packing functions in which a value of it was recognised. ? = the same value could be there by accident. A value the page encrypted itself is not recognised';
const VIA = { send: '', store: 'cookie/storage ', message: '', wasm: 'WASM ', take: '' };
const intoText = (into) => into.map((w) => `${VIA[w.kind]}${w.to}${w.sure ? '' : ' ?'}`).join(', ');
const ofKind = (groups, kind) => groups.filter((g) => g.first.kind === kind);
const latest = (groups) => groups.reduce((a, b) => (b.at > a.at ? b : a)).last;
const howMany = (groups, of) => new Set(groups.map((g) => of(g.first))).size;
function apiRows(app, items, { groups }) {
  const different = differentAnswers(items);
  return [...Map.groupBy(ofKind(groups, 'take'), (g) => reading(g.first))].map(([name, list]) => {
    const last = latest(list);
    const seen = sum(list, (g) => g.calls);
    const known = app.counts?.get(name)?.n;
    return {
      name,
      last,
      first: list[0].first,
      events: sum(list, (g) => g.n),
      seen,
      calls: Math.max(seen, known ?? 0),
      op: [...new Set(list.map((g) => opOf(g.first)))].join(' '),
      values: different.get(name) ?? 0,
      into: app.ends?.[name] ?? [],
      sites: howMany(list, (i) => `${i.who?.script} ${i.who?.line}:${i.who?.column}`),
      scripts: howMany(list, (i) => i.who?.script ?? i.who?.url),
      group: last.group,
    };
  });
}
export const apis = (app, items) => {
  const rows = apiRows(app, items, tally(items));
  const names = new Set(rows.map((r) => r.name));
  const others = [...(app.counts ?? [])]
    .filter(([name]) => !names.has(name))
    .map(([name, { n, group }]) => ({ name, calls: n, group }));
  const { counted } = app.state;
  const only = !counted && app.state.into;
  const small = app.room < 500;
  const out = rows.filter((r) => r.into.length);
  const choices = [
    [small ? 'Caller' : 'With caller', !counted && !only, () => app.set({ counted: false, into: false }), rows.length],
    ['Goes to', only, () => app.set({ counted: false, into: true }), app.ends ? out.length : '…'],
    [small ? 'None' : 'Counted only', counted, () => app.set({ counted: true }), others.length],
  ];
  if (counted) {
    return el(
      'div',
      { class: 'whole' },
      viewBar(app, 'counted', choices, `${count(others.length)} APIs  ${count(sum(others, (r) => r.calls))} calls`),
      grid(app, 'counted', {
        rows: others,
        sort: ['n', true],
        empty: app.counts ? 'No API without a recorded caller' : 'The filter asks for a caller, which these have not',
        columns: [
          { key: 'name', title: 'API', value: (r) => r.name, apart: (r) => r.name },
          {
            ...N,
            about: 'The counter of the engine when it was last written, at the 1st, 2nd, 4th, 8th call',
            width: '90px',
          },
        ],
      }),
    );
  }
  return el(
    'div',
    { class: 'whole' },
    viewBar(
      app,
      'api',
      choices,
      `${count(rows.length)} APIs  ${atLeast(total(rows))} calls, ${count(sum(rows, (r) => r.seen))} with caller`,
    ),
    grid(app, 'api', {
      rows: only ? out : rows,
      sort: ['n', true],
      attributes: (r) => ({ 'data-api': r.name, chosen: app.state.chosen === `api ${r.name}` }),
      columns: [
        { key: 'name', title: 'API', width: 'minmax(0, 1.7fr)', value: (r) => r.name, apart: (r) => r.name },
        { key: 'op', title: 'Op', width: '62px', from: 700, soft: true, value: (r) => r.op },
        EVERY,
        {
          key: 'seen',
          title: 'With caller',
          about: ATLEAST,
          width: '72px',
          num: true,
          soft: true,
          from: 800,
          value: (r) => r.seen,
          text: (r) => count(r.seen),
        },
        {
          key: 'values',
          title: 'Distinct',
          about: 'Different values it gave',
          width: '62px',
          num: true,
          from: 700,
          value: (r) => r.values,
          text: (r) => count(r.values),
        },
        { key: 'value', title: 'Last value', width: 'minmax(0, 1.3fr)', value: (r) => resultOf(r.last) },
        { key: 'sites', title: 'Sites', about: 'Call sites', width: '48px', num: true, value: (r) => r.sites },
        {
          key: 'into',
          title: 'Goes to',
          about: INTO,
          width: 'minmax(0, 1fr)',
          from: only ? 0 : 500,
          value: (r) => r.into.length || null,
          text: (r) => intoText(r.into),
        },
        {
          ...AT,
          value: (r) => spot(r.last.who),
          text: (r) => `${fnOf(r.last.who)} ${spot(r.last.who)}`,
          width: 'minmax(0, 1fr)',
        },
        {
          key: 't',
          title: 'First t',
          width: '76px',
          num: true,
          soft: true,
          from: 700,
          value: (r) => r.first.at,
          text: (r) => since(r.first.at, app.start),
        },
        { key: 'group', title: 'Category', width: '130px', from: 1000, soft: true, value: (r) => r.group },
        {
          key: 'scripts',
          title: 'Scripts',
          about: 'Different scripts that used it',
          width: '56px',
          num: true,
          extra: true,
          value: (r) => r.scripts,
        },
        {
          key: 'last',
          title: 'Last t',
          width: '76px',
          num: true,
          soft: true,
          extra: true,
          value: (r) => r.last.at,
          text: (r) => since(r.last.at, app.start),
        },
        {
          key: 'events',
          title: 'Events',
          about: 'Recorded events behind this row',
          width: '56px',
          num: true,
          soft: true,
          extra: true,
          value: (r) => r.events,
          text: (r) => count(r.events),
        },
      ],
    }),
  );
};

// --- Network
// What came back, also what of it was not recorded. A least number where nobody knows how much that was.
const downSize = (i) => (i.received === undefined ? undefined : i.received + (i.missing ?? 0));
const downOf = (list) => `${list.some((i) => i.cut && !i.missing) ? '≥' : ''}${bytes(sum(list, downSize))}`;
const pathOf = (i) => {
  const u = URL.parse(i.url);
  return u ? `${u.pathname}${u.search}` : i.url;
};
const LEAST = 340; // Below this a method has room for three letters
const APART = 900; // Host and path have a column of their own from here
const NORMAL_CLOSE = [0, 1000, 1001, 1005]; // Codes of a WebSocket: nothing went wrong, or none was said
/** What there is to say beside the code. Nothing when all is well. */
function stateOf(item) {
  const error = errorOf(item);
  if (error) return [error.name, 'error'];
  if (item.unfinished) return ['not ended', 'unfinished'];
  if (!item.done && item.took === undefined && !item.redirected) return ['open', 'pending'];
  if (item.closed && !NORMAL_CLOSE.includes(item.closed.code)) return [`closed ${item.closed.code}`];
  return [item.cached ? 'cache' : ''];
}
function aboutAnswer(item) {
  const { full, error } = answerOf(item);
  return [
    full || 'No answer yet',
    error?.number && `net error ${error.number}`,
    error && item.status && `${count(item.received ?? 0)} B of the answer recorded`,
    item.beside,
    item.redirected && `→ ${item.redirected}`,
  ]
    .filter(Boolean)
    .join('\n');
}
export function network(app, items) {
  const all = items.filter((i) => i.kind === 'send');
  const isShown = SHOW[app.state.show][1];
  const list = all.filter(isShown);
  const hasState = app.room >= 600; // Without that column the name of an error stands in place of the code
  const codeOf = (i) => {
    if (i.status || !i.error) return answerOf(i).code;
    return hasState ? '—' : shortError(errorOf(i).name, narrow(app) ? 11 : 24);
  };
  const codeRoom = hasState ? 0 : maximum(list, (i) => codeOf(i).length) * LETTER + (narrow(app) ? 10 : 22);
  const longest = maximum(all, (i) => errorOf(i)?.name.length ?? 0);
  const anyAnswer = app.anyAnswer.filter((i) => i.kind === 'send' && isShown(i));
  const from = list.reduce((n, i) => Math.min(n, i.at), Infinity);
  const to = list.reduce((n, i) => Math.max(n, i.at + (i.took ?? 0)), from + 1);
  const fall = (i) =>
    el('i', {
      class: i.error ? 'fall failed' : 'fall',
      left: `${((i.at - from) / (to - from)) * 100}%`,
      width: `${((i.took ?? to - i.at) / (to - from)) * 100}%`,
      title: i.took === undefined ? 'pending' : millis(i.took),
    });
  return el(
    'div',
    { class: 'whole' },
    viewBar(
      app,
      'network',
      [
        ...choicesOf(all, app.state.show).map(([k, title, n]) => [
          title,
          k === app.state.show,
          () => app.set({ show: k }),
          n,
        ]),
        null,
        ...answerChoices(anyAnswer, app.state.query).map(([title, isOn, query, n]) => [
          title,
          isOn,
          () => app.filterBy(query),
          n,
        ]),
      ],
      `${bytes(sum(list, (i) => i.sent))} up  ${downOf(list)} down  ${plural(new Set(list.map((i) => host(i.url))).size, 'host')}`,
    ),
    grid(app, 'network', {
      rows: list,
      attributes: eventRow(app),
      empty: app.state.show === 'all' ? 'No requests' : `No requests of the kind ${SHOW[app.state.show][0]}`,
      columns: [
        {
          key: 'id',
          title: '#',
          about: 'Event',
          width: '56px',
          num: true,
          soft: true,
          from: 1300,
          value: (i) => i.id,
        },
        {
          key: 'status',
          title: 'Code',
          about: 'Code of the answer',
          width: `${Math.max(narrow(app) ? 40 : 56, codeRoom)}px`,
          num: true,
          value: (i) => i.status ?? errorOf(i)?.number,
          text: codeOf,
          bad: isFailed,
          cell: (i, code) => {
            const state = { 'data-state': answerOf(i).state };
            const dot = !narrow(app) && el('i', { class: 'dot', ...state });
            return el('span', { title: aboutAnswer(i) }, dot, el('span', state, code));
          },
        },
        {
          key: 'method',
          title: 'Method',
          width: app.room < LEAST ? '30px' : narrow(app) ? '46px' : '58px',
          value: (i) => i.method,
        },
        {
          key: 'host',
          title: 'Host',
          width: `minmax(${app.room < 1100 ? 140 : 176}px, 1.2fr)`,
          from: APART,
          value: (i) => host(i.url),
          cell: (i, name) => cutInFront(name),
        },
        {
          key: 'path',
          title: 'Path',
          width: 'minmax(0, 2fr)',
          value: pathOf,
          apart: (i) => (app.room < APART ? requestName(i.url, narrow(app)) : pathOf(i)),
          cell: (i, name) =>
            el(
              'span',
              // Beside such a short name a host would only be two letters.
              { class: 'with-small', title: narrow(app) ? i.url : undefined },
              app.smallPictures.of(i, narrow(app)),
              app.room < APART ? inTwo(name) : name,
            ),
        },
        ...markColumn(app, (i) => app.marks.of(i)),
        {
          key: 'state',
          title: 'State',
          about: 'Network error by its name in Chromium, or what else is not as usual',
          width: `minmax(70px, ${Math.min(260, Math.max(90, longest * LETTER))}px)`,
          from: 600,
          value: (i) => stateOf(i)[0],
          cell: (i, words) => el('span', { 'data-state': stateOf(i)[1], title: aboutAnswer(i) }, words),
        },
        { key: 'type', title: 'Type', width: '52px', from: 700, soft: true, value: (i) => i.holds ?? i.type },
        {
          key: 'up',
          title: 'Up',
          width: '64px',
          num: true,
          from: 1000,
          value: (i) => i.sent || null,
          text: (i) => (i.sent ? bytes(i.sent) : ''),
        },
        {
          key: 'down',
          title: 'Down',
          width: narrow(app) ? '56px' : '66px',
          num: true,
          value: downSize,
          about: 'Bytes of the answer, unpacked when all of it was recorded',
          text: (i) => downOf([i]),
        },
        {
          key: 'took',
          title: 'Duration',
          width: '66px',
          num: true,
          from: 500,
          value: (i) => i.took,
          text: (i) => (i.took === undefined ? '' : millis(i.took)),
        },
        {
          key: 'by',
          title: 'Initiator',
          width: 'minmax(0, 1fr)',
          from: 1000,
          soft: true,
          value: (i) => (i.who ? `${fnOf(i.who)} ${spot(i.who)}` : ''),
        },
        { ...T(app), from: 1300 },
        {
          key: 'fall',
          title: 'Waterfall',
          width: 'minmax(0, 150px)',
          from: 1200,
          value: (i) => i.at,
          text: (i) => since(i.at, from),
          cell: fall,
        },
        { key: 'party', title: 'Party', width: '96px', from: 1600, soft: true, value: (i) => PARTIES[i.party] ?? '' },
        { key: 'url', title: 'URL', width: 'minmax(0, 2fr)', extra: true, soft: true, value: (i) => i.url },
        {
          key: 'end',
          title: 'End t',
          width: '76px',
          num: true,
          soft: true,
          extra: true,
          value: (i) => (i.took === undefined ? null : i.at + i.took),
          text: (i) => (i.took === undefined ? '' : since(i.at + i.took, app.start)),
        },
        {
          key: 'mime',
          title: 'Content-Type',
          width: 'minmax(0, 160px)',
          soft: true,
          extra: true,
          value: (i) => i.mime ?? '',
        },
        {
          key: 'server',
          title: 'Server',
          width: 'minmax(0, 120px)',
          soft: true,
          extra: true,
          value: (i) => i.server ?? '',
        },
        ...app.requestColumns.columns(),
        ...WHERE,
      ],
    }),
  );
}

// --- Scripts
const keyOf = (who) => who.script ?? `?${who.url}`;
// Every script the engine compiled, also those that did nothing that is recorded, and what each of them did.
function scriptRows(app, { groups }) {
  const all = new Map(app.sources.map((s) => [s.id, { ...s, ms: 0, apis: new Set(), calls: 0, sends: 0, writes: 0 }]));
  for (const { first: i, n, calls, ms } of groups) {
    if (!i.who) continue;
    const key = keyOf(i.who);
    if (!all.has(key))
      all.set(key, {
        id: key,
        url: i.who.url,
        kind: 'not recorded',
        ms: 0,
        apis: new Set(),
        calls: 0,
        sends: 0,
        writes: 0,
      });
    const row = all.get(key);
    if (i.kind === 'run') row.ms += ms;
    else if (i.kind === 'take') {
      row.apis.add(i.name);
      row.calls += calls;
    } else if (i.kind === 'send') row.sends += n;
    else if (i.kind === 'store') row.writes += n;
  }
  return [...all.values()];
}
// The same code compiled again is one row, with everything its copies did.
function families(all) {
  const rows = new Map();
  for (const s of all) {
    const row = rows.get(s.family ?? s.id);
    if (!row) {
      rows.set(s.family ?? s.id, { ...s, apis: new Set(s.apis), copies: 1, texts: new Set([s.text]) });
      continue;
    }
    for (const k of ['ms', 'calls', 'sends', 'writes', 'copies']) row[k] += s[k] ?? 1;
    for (const a of s.apis) row.apis.add(a);
    row.texts.add(s.text);
    row.last = s.at;
  }
  return [...rows.values()];
}
const scriptAttributes = (app) => (s) => ({
  'data-script': s.id,
  'data-mark': markOf(app.marks.ofScript(s.id)),
  chosen: app.state.chosen === `script ${s.id}`,
  'data-url': s.url,
});
const blank = (n) => (n ? count(n) : '');
const SCRIPT_COLUMNS = (app) => {
  const { most } = app;
  return [
    {
      key: 'id',
      title: 'Id',
      width: '46px',
      num: true,
      soft: true,
      from: 500,
      value: (s) => (typeof s.id === 'number' ? s.id : null),
      text: (s) => (typeof s.id === 'number' ? s.id : ''),
    },
    {
      key: 'url',
      title: 'Script',
      width: 'minmax(0, 2fr)',
      value: (s) => codeName(s).join('  '),
      apart: (s) => inOne(codeName(s)),
      cell: (s, name) => inTwo(name),
    },
    { key: 'kind', title: 'Kind', width: '66px', from: 700, soft: true, value: (s) => s.kind },
    app.state.part === 'scripts' && {
      key: 'copies',
      title: '×',
      about: 'How often it was compiled, and how many different texts that were',
      width: '44px',
      num: true,
      from: 500,
      value: (s) => (s.copies > 1 ? s.copies : null),
      text: (s) => (s.copies > 1 ? `${s.copies}${s.texts.size > 1 ? `/${s.texts.size}` : ''}` : ''),
    },
    {
      key: 'size',
      title: 'Size',
      width: '62px',
      num: true,
      value: (s) => s.size,
      text: (s) => (s.size === undefined ? '' : bytes(s.size)),
    },
    app.isSampled && {
      key: 'ms',
      title: 'CPU',
      width: narrow(app) ? '60px' : '96px',
      num: true,
      value: (s) => s.ms || null,
      text: (s) => (s.ms ? millis(s.ms) : ''),
      cell: (s) => barred('run', s.ms / most, s.ms ? millis(s.ms) : ''),
    },
    {
      key: 'apis',
      title: 'APIs',
      width: '38px',
      num: true,
      value: (s) => s.apis.size || null,
      text: (s) => blank(s.apis.size),
    },
    { key: 'party', title: 'Party', width: '92px', soft: true, from: 1000, value: (s) => PARTIES[s.party] ?? '' },
    {
      key: 'calls',
      title: 'Calls ≥',
      about: ATLEAST,
      width: '58px',
      num: true,
      from: 700,
      value: (s) => s.calls || null,
      text: (s) => blank(s.calls),
    },
    {
      key: 'sends',
      title: 'Req',
      width: '30px',
      num: true,
      value: (s) => s.sends || null,
      text: (s) => blank(s.sends),
    },
    {
      key: 'writes',
      title: 'Cookies',
      width: '56px',
      num: true,
      from: 700,
      value: (s) => s.writes || null,
      text: (s) => blank(s.writes),
    },
    {
      key: 't',
      title: 'Compiled t',
      width: '76px',
      num: true,
      soft: true,
      from: 900,
      value: (s) => s.at,
      text: (s) => (s.at === undefined ? '' : since(s.at, app.start)),
    },
    {
      key: 'last',
      title: 'Last compiled t',
      width: '90px',
      num: true,
      soft: true,
      extra: true,
      value: (s) => s.last ?? s.at,
      text: (s) => ((s.last ?? s.at) === undefined ? '' : since(s.last ?? s.at, app.start)),
    },
    { key: 'address', title: 'URL', width: 'minmax(0, 2fr)', soft: true, extra: true, value: (s) => s.url },
    ...markColumn(app, (s) => app.marks.ofScript(s.id)),
    {
      key: 'maker',
      title: 'Compiled by',
      width: 'minmax(0, 1fr)',
      from: 900,
      soft: true,
      value: (s) => (s.maker ? `${fnOf(s.maker)} ${spot(s.maker)}` : ''),
    },
  ].filter(Boolean);
};
const functionOf = ({ first: { who } }) => `${keyOf(who)}|${who.fn}|${who.range?.[0] ?? who.line}`;
const functionRows = ({ groups }) =>
  [
    ...Map.groupBy(
      groups.filter((g) => g.first.who),
      functionOf,
    ).values(),
  ].map((list) => {
    const [runs, takes, sends] = ['run', 'take', 'send'].map((kind) => ofKind(list, kind));
    return {
      who: list[0].first.who,
      last: latest(list),
      ms: sum(runs, (g) => g.ms),
      runs: sum(runs, (g) => g.times),
      apis: howMany(takes, reading),
      calls: sum(takes, (g) => g.calls),
      sends: sum(sends, (g) => g.n),
    };
  });
// Totals only grow, so the last event of a function has the right one.
const wasmRows = ({ rest }) =>
  [...Map.groupBy(rest.wasm ?? [], (i) => `${i.pid} ${i.worker} ${i.module} ${i.how} ${i.function}`).values()].map(
    (list) => ({ last: list.findLast((i) => i.args) ?? list.at(-1), calls: maximum(list, (i) => i.total) }),
  );

const cpuOf = (app, rows) => (app.isSampled ? `${millis(sum(rows, (r) => r.ms))} CPU` : 'CPU not sampled');
const costOf = (app) => (app.isSampled ? 'ms' : 'calls'); // What scripts are sorted by
export function scripts(app, items) {
  const { part, query } = app.state;
  const tallied = tally(items);
  const [all, functions, wasm] = [
    scriptRows(app, tallied).filter((s) => !(query || app.state.party) || s.ms || s.apis.size || s.sends || s.writes),
    functionRows(tallied),
    wasmRows(tallied),
  ];
  const distinct = families(all);
  const choices = [
    ['Scripts', 'scripts', distinct],
    ['Compilations', 'compiled', all],
    ['Functions', 'functions', functions],
    ['WASM boundary', 'wasm', wasm],
  ].map(([title, key, rows]) => [title, part === key, () => app.set({ part: key }), rows.length]);
  const whole = (facts, table) => el('div', { class: 'whole' }, viewBar(app, part, choices, facts), table);
  const shown = part === 'compiled' ? all : distinct;
  app.most = maximum(part === 'functions' ? functions : shown, (r) => r.ms);
  if (part === 'wasm') {
    return whole(
      `${count(sum(wasm, (r) => r.calls))} calls`,
      grid(app, 'wasm', {
        rows: wasm,
        sort: ['n', true],
        empty: 'No calls between JavaScript and WASM',
        attributes: (r) => itemRow(app)(r.last),
        columns: [
          { key: 'way', title: 'Direction', width: '76px', value: (r) => opOf(r.last) },
          { key: 'name', title: 'Function', value: (r) => targetOf(r.last), apart: (r) => targetOf(r.last) },
          N,
          { key: 'value', title: 'Last call', width: 'minmax(0, 1.6fr)', value: (r) => resultOf(r.last) },
          {
            key: 'module',
            title: 'Module',
            width: 'minmax(0, 130px)',
            from: 700,
            soft: true,
            value: (r) => r.last.module,
          },
          { ...AT, value: (r) => spot(r.last.who) },
        ],
      }),
    );
  }
  if (part === 'functions') {
    return whole(
      cpuOf(app, functions),
      grid(app, 'functions', {
        rows: functions,
        sort: ['calls', true],
        attributes: (f) => itemRow(app)(f.last),
        columns: [
          { key: 'fn', title: 'Function', value: (f) => fnOf(f.who) },
          { key: 'src', title: 'Location', width: 'minmax(0, 1.4fr)', soft: true, value: (f) => spot(f.who) },
          {
            key: 'range',
            title: 'Offsets',
            about: 'Where its text begins and ends in the script',
            width: '120px',
            from: 900,
            soft: true,
            value: (f) => f.who.range?.[0],
            text: (f) => f.who.range?.join('–') ?? '',
          },
          ...(app.isSampled
            ? [
                {
                  key: 'ms',
                  title: 'CPU',
                  width: '96px',
                  num: true,
                  value: (f) => f.ms || null,
                  text: (f) => (f.ms ? millis(f.ms) : ''),
                  cell: (f) => barred('run', f.ms / app.most, f.ms ? millis(f.ms) : ''),
                },
                {
                  key: 'runs',
                  title: 'Entries',
                  about: 'How often the browser called it',
                  width: '58px',
                  num: true,
                  from: 700,
                  value: (f) => f.runs || null,
                  text: (f) => blank(f.runs),
                },
              ]
            : []),
          {
            key: 'apis',
            title: 'APIs',
            width: '48px',
            num: true,
            value: (f) => f.apis || null,
            text: (f) => blank(f.apis),
          },
          {
            key: 'calls',
            title: 'Calls ≥',
            about: ATLEAST,
            width: '58px',
            num: true,
            value: (f) => f.calls || null,
            text: (f) => blank(f.calls),
          },
          {
            key: 'sends',
            title: 'Req',
            width: '40px',
            num: true,
            value: (f) => f.sends || null,
            text: (f) => blank(f.sends),
          },
        ],
      }),
    );
  }
  return whole(
    `${bytes(sum(all, (s) => s.size))} source  ${cpuOf(app, all)}`,
    grid(app, part, {
      rows: shown,
      sort: [costOf(app), true],
      attributes: scriptAttributes(app),
      columns: SCRIPT_COLUMNS(app),
    }),
  );
}

// --- Trace
// The same call from the same place again and again, such as a script that asks for the time, is one row.
const ALONE = ['send', 'store', 'pause', 'crash', 'agent', 'console'];
function fold(items, isWanted) {
  const rows = [];
  let row;
  let site = -1; // Of the last row, if more can be added to it
  for (const i of items) {
    if (!isWanted(i)) continue;
    const own = groupOf(i).site;
    if (own === site && !i.marked) {
      row.i = i;
      row.calls += callsOf(i);
      continue;
    }
    rows.push((row = { i, at: i.at, calls: callsOf(i) }));
    site = i.marked || ALONE.includes(i.kind) ? -1 : own;
  }
  return rows;
}
// Somebody who steps through the events draws the same ones again and again. Marked ones stand alone, so a mark makes
// other rows of them.
let folded = {}; // { items, wanted, round: of the marks, rows, counts: kind -> events }
function foldedOf(items, wanted, round) {
  if (folded.items === items && folded.wanted === wanted && folded.round === round) return folded;
  const rows = fold(items, wanted === 'all' ? () => true : (i) => (wanted ? i.kind === wanted : i.kind !== 'run'));
  const counts = {};
  for (const { kind } of items) counts[kind] = (counts[kind] ?? 0) + 1;
  folded = { items, wanted, round, rows, counts };
  return folded;
}
export function trace(app, items) {
  const wanted = app.state.kind;
  const { rows, counts } = foldedOf(items, wanted, app.marks.round);
  const choices = [
    ['', 'Default'],
    ...Object.entries({ ...KINDS, ...OTHER_KINDS }).filter(([k]) => counts[k] || k === wanted),
    ['all', 'All'],
  ].map(([k, title]) => [title, k === wanted, () => app.set({ kind: k }), counts[k]]);
  return el(
    'div',
    { class: 'whole' },
    viewBar(app, 'trace', choices, `${count(rows.length)} rows`),
    grid(app, 'trace', {
      rows,
      empty: 'No events of this kind',
      attributes: (r) => ({
        ...eventRow(app)(r.i),
        'data-kind': r.i.kind,
        'data-later': app.state.head !== null && r.at > app.state.head,
      }),
      columns: [
        { key: 'id', title: '#', width: '56px', num: true, soft: true, from: 700, value: (r) => r.i.id },
        { ...T(app), value: (r) => r.at, text: (r) => since(r.at, app.start, narrow(app) ? 2 : 4) },
        { key: 'pid', title: 'Pid', width: '44px', num: true, soft: true, from: 1000, value: (r) => r.i.pid },
        {
          key: 'op',
          title: 'Op',
          width: narrow(app) ? '58px' : '78px',
          value: (r) => opOf(r.i),
          cell: (r) => el('span', {}, el('span', { class: 'dot' }), opOf(r.i)),
        },
        {
          key: 'target',
          title: 'Target',
          width: narrow(app) ? 'minmax(0, 1.4fr)' : 'minmax(0, 1.1fr)',
          value: (r) => targetOf(r.i),
          apart: (r) => (r.i.kind === 'send' ? requestName(r.i.url) : targetOf(r.i)),
          cell: (r, name) => (r.i.kind === 'send' ? inTwo(name) : name),
        },
        {
          key: 'value',
          title: 'Arguments → result',
          width: narrow(app) ? 'minmax(0, 1fr)' : 'minmax(0, 1.3fr)',
          value: (r) => resultOf(r.i),
        },
        {
          key: 'n',
          title: '×',
          width: narrow(app) ? '34px' : '46px',
          num: true,
          soft: true,
          from: rows.some((r) => r.calls > 1) ? 0 : 500,
          value: (r) => r.calls,
          text: (r) => (r.calls > 1 ? count(r.calls) : ''),
        },
        ...markColumn(app, (r) => app.marks.of(r.i)),
        { ...CALLER, value: (r) => fnOf(r.i.who) },
        { ...AT, value: (r) => spot(r.i.who) },
        { key: 'group', title: 'Category', width: '120px', soft: true, extra: true, value: (r) => r.i.group ?? '' },
        {
          key: 'offset',
          title: 'Function offsets',
          about: 'Where the text of the function begins and ends in the script',
          width: '120px',
          soft: true,
          extra: true,
          value: (r) => r.i.who?.range?.[0],
          text: (r) => r.i.who?.range?.join('–') ?? '',
        },
        ...WHERE.map((c) => ({ ...c, value: (r) => c.value(r.i), text: (r) => (c.text ?? c.value)(r.i) })),
      ],
    }),
  );
}

// --- Overview
const DIFF = { added: '+', changed: '~', gone: '-' };
const WHAT = { scripts: 'script', hosts: 'host', readings: 'api', cookies: 'cookie' };
const CARD = 472; // The least width of a card of the overview, and the space after it
const cardRoom = (app) => (app.room + 12) / Math.max(1, Math.floor((app.room + 12) / CARD)) - 12;
function changes(app) {
  const c = app.change;
  if (!c) return null;
  const behind = (c.others ?? []).map((k) => ({
    how: '~',
    what: WHAT[k],
    name: `(others behind the first ${MOST_NAMES}, not known which)`,
  }));
  const rows = behind.concat(
    Object.keys(WHAT).flatMap((k) =>
      Object.keys(DIFF).flatMap((h) => (c[k][h] ?? []).map((name) => ({ how: DIFF[h], what: WHAT[k], name }))),
    ),
  );
  return block(
    'Diff to previous visit',
    new Date(c.since).toLocaleString([], { dateStyle: 'short', timeStyle: 'medium' }),
    grid(app, 'diff', {
      room: cardRoom(app),
      rows,
      most: 40,
      empty: 'Same scripts, hosts, APIs and cookies',
      columns: [
        { key: 'how', title: '±', width: '24px', value: (r) => r.how, bad: (r) => r.how === '-' },
        { key: 'what', title: 'Kind', width: '54px', soft: true, value: (r) => r.what },
        { key: 'name', title: 'Name', value: (r) => r.name },
      ],
    }),
    button('Clear visit history', app.forgetVisits),
  );
}

// The few columns the overview has room for, with the one it is sorted by at any width.
const topColumns = (app) => {
  const keys = ['url', 'size', costOf(app), 'apis', 'sends'];
  return SCRIPT_COLUMNS(app)
    .filter((c) => keys.includes(c.key))
    .map((c) => (c.key === 'calls' ? { ...c, from: 0 } : c));
};
const several = (groups, of) => count(new Set(groups.map((g) => of(g.first)).filter(Boolean)).size);
export function overview(app, items) {
  const tallied = tally(items);
  const {
    groups: alike,
    rest: { send: sends = [], store: stores = [] },
  } = tallied;
  const api = apiRows(app, items, tallied);
  const every = total(api);
  const groups = [...Map.groupBy(api, (r) => r.group)]
    .map(([name, rows]) => ({
      name,
      apis: rows.length,
      ...total(rows),
      names: rows
        .toSorted((a, b) => b.calls - a.calls)
        .map((r) => r.name)
        .join(', '),
    }))
    .sort((a, b) => LAST.indexOf(a.name) - LAST.indexOf(b.name) || b.apis - a.apis);
  const hosts = [...Map.groupBy(sends, (i) => host(i.url))].map(([name, list]) => ({
    name,
    party: PARTIES[mostTelling(list.map((i) => i.party))] ?? '',
    n: list.length,
    up: sum(list, (i) => i.sent),
    down: sum(list, downSize),
    downSaid: downOf(list),
    ...failuresIn(list),
  }));
  const isTight = cardRoom(app) < 640; // The name of a host goes first, and its party stands behind it
  const list = scriptRows(app, tallied);
  app.most = maximum(list, (s) => s.ms);
  // The bars say what the table is sorted by.
  const barBy = (table, keys) => keys.find((key) => key === app.state.sort[table]?.[0]) ?? keys[0];
  const [hostBar, groupBar] = [barBy('hosts', ['n', 'down', 'up']), barBy('groups', ['apis', 'n'])];
  const groupSize = (g) => (groupBar === 'n' ? g.calls : g.apis);
  const [wideGroup, wideHost] = [maximum(groups, groupSize), maximum(hosts, (h) => h[hostBar])];
  const times = timesOf(sends);
  const rankBy = (title, key) =>
    button(title, () => app.set({ sort: { ...app.state.sort, hosts: [key, true] } }), {
      'aria-pressed': String(hostBar === key),
    });
  const cookies = [...Map.groupBy(stores, (i) => `${i.name} ${i.domain}`).values()].map((l) => ({
    last: l.at(-1),
    calls: sum(l, (i) => i.count ?? 1),
  }));
  const fact = (name, value, tab) =>
    el(
      'button',
      { type: 'button', onclick: () => app.open(tab) },
      el('span', { class: 'soft' }, name),
      ' ',
      el('b', {}, value),
    );
  return el(
    'div',
    {},
    app.numbers.draw(app, { items, sends, calls: atLeast(every), from: app.time.from, to: app.time.to }),
    sends.length > 0 &&
      block('Requests over time', typeKey(sends), el('div', { class: 'request-time', 'data-own': true })),
    sends.length > 0 && block('Answers', plural(sends.length, 'request'), answers(sends)),
    el(
      'div',
      { class: 'strip', 'data-key': 'strip' },
      fact('cpu', app.isSampled ? millis(sum(ofKind(alike, 'run'), (g) => g.ms)) : 'not sampled', 'Scripts'),
      fact('APIs', count(api.length), 'API'),
      fact('cookies', count(cookies.length), 'Trace'),
      fact('cookie writes', count(callsIn(stores)), 'Trace'),
      fact('scripts', count(list.length), 'Scripts'),
      fact(
        'made at run time',
        count(list.filter((s) => ['eval', 'anonymous', 'blob', 'data'].includes(s.kind)).length),
        'Scripts',
      ),
      fact('WASM modules', count(list.filter((s) => s.kind === 'wasm').length), 'Scripts'),
      fact(
        'processes',
        several(alike, (i) => i.pid),
        'Trace',
      ),
      fact(
        'workers',
        several(alike, (i) => i.worker),
        'Trace',
      ),
    ),
    el(
      'div',
      { class: 'blocks' },
      block(
        'Hosts',
        el(
          'span',
          { class: 'bar' },
          el('span', {}, plural(hosts.length, 'host')),
          rankBy('Requests', 'n'),
          rankBy('Down', 'down'),
          rankBy('Up', 'up'),
        ),
        grid(app, 'hosts', {
          room: cardRoom(app),
          rows: hosts,
          most: 14,
          sort: ['n', true],
          attributes: (h) => ({ 'data-query': `Network ${only('host', h.name)}` }),
          columns: [
            {
              key: 'name',
              title: 'Host',
              value: (h) => h.name,
              cell: (h, name) =>
                ranked(
                  h[hostBar] / wideHost,
                  h.party === PARTIES.first ? 'first' : 'send',
                  cutInFront(name),
                  isTight && el('span', { class: 'soft' }, h.party),
                ),
            },
            {
              key: 'party',
              title: 'Party',
              width: '96px',
              soft: true,
              from: isTight && Infinity,
              value: (h) => h.party,
            },
            { key: 'n', title: 'Req', width: isTight ? '38px' : '44px', num: true, value: (h) => h.n },
            {
              key: 'up',
              title: 'Up',
              from: hostBar === 'up' ? 0 : 500,
              width: isTight ? '62px' : '90px',
              num: true,
              value: (h) => h.up,
              text: (h) => bytes(h.up),
            },
            {
              key: 'down',
              title: 'Down',
              from: hostBar === 'up' ? 500 : 0,
              width: isTight ? '56px' : '70px',
              num: true,
              value: (h) => h.down,
              text: (h) => h.downSaid,
            },
            ...[
              ['client', '4xx', 'status:4xx'],
              ['server', '5xx', 'status:5xx'],
              ['net', 'Net', 'error:*'],
            ].map(([key, title, word]) => ({
              key,
              title,
              from: 500,
              about: { net: 'Requests with a network error' }[key] ?? `Requests with a code of ${title}`,
              width: isTight ? '24px' : '34px',
              num: true,
              value: (h) => h[key] || null,
              bad: () => true,
              cell: (h, n) => el('span', { 'data-query': n && `Network ${only('host', h.name)} ${word}` }, n),
            })),
          ],
        }),
      ),
      sends.length > 0 && block('Duration', timesSaid(times), durations(times)),
      block(
        'API surface',
        `${plural(api.length, 'API')}  ${atLeast(every)} calls`,
        grid(app, 'groups', {
          room: cardRoom(app),
          rows: groups,
          most: 14,
          attributes: (g) => ({ 'data-query': `API ${only('cat', g.name)}` }),
          columns: [
            {
              key: 'name',
              title: 'Category',
              width: narrow(app) ? undefined : 'minmax(0, 190px)',
              value: (g) => g.name,
              cell: (g, name) => ranked(groupSize(g) / wideGroup, 'take', el('span', {}, name)),
            },
            {
              key: 'apis',
              title: 'APIs',
              width: '80px',
              num: true,
              value: (g) => g.apis,
            },
            EVERY,
            { key: 'names', title: 'Most used', soft: true, from: 450, value: (g) => g.names },
          ],
        }),
      ),
      block(
        app.isSampled ? 'Scripts by CPU' : 'Scripts by API calls',
        plural(list.length, 'script'),
        grid(app, 'top scripts', {
          room: cardRoom(app),
          rows: list,
          most: 12,
          sort: [costOf(app), true],
          attributes: scriptAttributes(app),
          columns: topColumns(app),
        }),
      ),
      ...(app.behind ? behindBlocks(app, app.behind, block, cardRoom(app)) : []),
      app.left?.length > 0 &&
        block(
          'API values found in uploads',
          plural(app.left.length, 'host'),
          grid(app, 'left', {
            room: cardRoom(app),
            rows: app.left,
            most: 12,
            attributes: (r) => ({ 'data-query': `Network ${only('host', r.host)}` }),
            columns: [
              { key: 'host', title: 'Host', width: 'minmax(0, 170px)', value: (r) => r.host, apart: (r) => r.host },
              { key: 'n', title: 'APIs', width: '44px', num: true, value: (r) => r.names.length },
              { key: 'names', title: 'Names', soft: true, value: (r) => r.names.join(', ') },
            ],
          }),
        ),
      cookies.length > 0 &&
        block(
          'Cookies',
          `${plural(cookies.length, 'cookie')}  ${plural(callsIn(stores), 'write')}`,
          grid(app, 'cookies', {
            room: cardRoom(app),
            rows: cookies,
            most: 14,
            attributes: (r) => itemRow(app)(r.last),
            columns: [
              { key: 'name', title: 'Name', value: (r) => targetOf(r.last), apart: (r) => targetOf(r.last) },
              { key: 'domain', title: 'Domain', width: 'minmax(0, 130px)', soft: true, value: (r) => r.last.domain },
              { key: 'size', title: 'Size', width: '46px', num: true, value: (r) => r.last.size },
              { ...N, title: 'Writes' },
              {
                key: 'by',
                title: 'Set by',
                width: 'minmax(0, 1fr)',
                soft: true,
                value: (r) =>
                  r.last.by === 'server'
                    ? 'Set-Cookie'
                    : r.last.by === 'unknown'
                      ? 'not known'
                      : `${fnOf(r.last.who)} ${spot(r.last.who)}`,
              },
            ],
          }),
        ),
      blindBlock(app, app.blind, block, cardRoom(app)),
      changes(app),
    ),
  );
}

// --- Breakpoints
export function breakpoints(app, items) {
  const { rules } = app;
  const change = (n, more) =>
    app.setRules({
      ...rules,
      stop: rules.stop.flatMap((s, i) => (i === n ? (more ? [stopRule({ ...s, ...more })].filter(Boolean) : []) : [s])),
    });
  const field = (rule, n, name, about, type = 'text') =>
    el('input', {
      name,
      type,
      'aria-label': about,
      title: about,
      value: rule[name] || '',
      min: type === 'number' ? 0 : undefined,
      placeholder: type === 'number' ? '0' : '*',
      autocomplete: 'off',
      spellcheck: 'false',
      onchange: (e) => change(n, { [name]: e.target.value }),
    });
  const stop = (e) => {
    e.preventDefault();
    const name = new FormData(e.target).get('name').trim();
    if (!name) return;
    e.target.reset();
    document.activeElement?.blur();
    app.setRules({ ...rules, stop: [...rules.stop, stopRule({ name })] });
  };
  const watch = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    e.target.reset();
    document.activeElement?.blur();
    app.setRules({
      ...rules,
      watch: [...rules.watch, { on: f.get('on'), what: f.get('what').trim(), site: f.get('site').trim() }],
    });
  };
  const hits = rules.watch.length ? items.filter((i) => rules.watch.some((r) => matches(r, i, app.siteOf(i)))) : [];
  const heads = (...names) => el('thead', {}, el('tr', {}, ...names.map((n) => el('th', {}, n))));
  return el(
    'div',
    { class: 'blocks one' },
    block(
      'Breakpoints',
      'active while C1 is open',
      el(
        'table',
        { class: 'rules' },
        heads('API', 'Site', 'Function', 'Script URL contains', 'Skip', ''),
        el(
          'tbody',
          {},
          ...rules.stop.map((r, n) =>
            el(
              'tr',
              { 'data-key': `stop ${r.name} ${n}` },
              el('td', { class: 'cut mono', title: r.name }, r.name),
              el('td', {}, field(r, n, 'site', 'Site')),
              el('td', {}, field(r, n, 'function', 'Function')),
              el('td', {}, field(r, n, 'script', 'Script URL contains')),
              el('td', {}, field(r, n, 'skip', 'Hits to skip', 'number')),
              el(
                'td',
                {},
                button('Remove', () => change(n, null)),
              ),
            ),
          ),
        ),
      ),
      el(
        'form',
        { class: 'add', 'data-list': 'stop', onsubmit: stop },
        el('input', {
          name: 'name',
          placeholder: 'Navigator.userAgent',
          'aria-label': 'API',
          autocomplete: 'off',
          spellcheck: 'false',
          list: 'apis',
        }),
        el('button', { class: 'plain' }, 'Add breakpoint'),
        el(
          'datalist',
          { id: 'apis' },
          ...[...new Set(items.filter((i) => i.kind === 'take' && i.how).map((i) => i.name))]
            .sort()
            .slice(0, 1500)
            .map((n) => el('option', { value: n })),
        ),
      ),
    ),
    block(
      'Watches',
      'notify, no pause; also with C1 closed',
      el(
        'table',
        { class: 'rules' },
        heads('Site', 'Event', 'Contains', ''),
        el(
          'tbody',
          {},
          ...rules.watch.map((r, n) =>
            el(
              'tr',
              { 'data-key': `watch ${n}` },
              el('td', { class: 'cut mono' }, r.site || '*'),
              el('td', { class: 'soft' }, r.on),
              el('td', { class: 'cut mono' }, r.what || '*'),
              el(
                'td',
                {},
                button('Remove', () => app.setRules({ ...rules, watch: rules.watch.filter((_, i) => i !== n) })),
              ),
            ),
          ),
        ),
      ),
      el(
        'form',
        { class: 'rule', onsubmit: watch },
        el('input', { name: 'site', placeholder: 'site *', 'aria-label': 'Site', autocomplete: 'off' }),
        el(
          'select',
          { name: 'on', 'aria-label': 'Event' },
          ...Object.keys(ON).map((v) => el('option', { value: v }, KINDS[v] ?? OTHER_KINDS[v])),
        ),
        el('input', { name: 'what', placeholder: 'canvas', 'aria-label': 'Contains', autocomplete: 'off' }),
        el('button', { class: 'plain', type: 'submit' }, 'Add watch'),
      ),
    ),
    block(
      'Hits',
      count(hits.length),
      grid(app, 'hits', {
        rows: hits,
        attributes: eventRow(app),
        empty: 'No hits',
        columns: [
          {
            key: 't',
            title: 'Time',
            width: '96px',
            soft: true,
            value: (i) => i.at,
            text: (i) => new Date(i.at).toISOString().slice(11, 23),
          },
          { key: 'site', title: 'Site', width: 'minmax(0, 130px)', value: (i) => host(app.siteOf(i)) },
          { key: 'op', title: 'Op', width: '56px', value: opOf },
          { key: 'target', title: 'Target', value: targetOf },
          { key: 'value', title: 'Result', from: 700, value: resultOf },
          AT,
        ],
      }),
    ),
  );
}
