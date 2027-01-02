// What pages, frames and workers wrote to the console, and errors nobody caught: the list, and the values of one line.
import { brief, insideOf, whoAt } from './console-lines.js';
import { count, el, fnOf, since, spot } from './format.js';
import { grid } from './grid.js';
import { markColumn, markOf } from './mark-menu.js';
import { viewBar } from './views.js';

const LEVELS = { error: 'Errors', warn: 'Warnings', info: 'Info', log: 'Log', debug: 'Debug', gap: 'Not kept' };
const INDENT = 12; // Pixels of one group
const DEEPEST = 12; // Groups. Further in, a line has no more room

const times = (i) => i.left ?? i.count ?? 1;
const placeOf = (who) => (who ? `${who.script} ${who.url} ${who.line}:${who.column}` : '');
const isSame = (a, b) =>
  a.value === b.value &&
  a.name === b.name &&
  a.indent === b.indent &&
  a.page === b.page &&
  a.isHandled === b.isHandled &&
  placeOf(a.who) === placeOf(b.who);

// The same line again and again is one row, which stands for the first of them: so a row stays what it is while more
// of them come.
function fold(items) {
  const rows = [];
  let row;
  for (const i of items) {
    const isMore = row && i.level !== 'gap' && !i.marked && !row.i.marked && isSame(row.i, i);
    if (isMore) {
      row.n += times(i);
      (row.more ??= new Set()).add(i.id);
    } else rows.push((row = { i, n: times(i), at: i.at }));
  }
  return rows;
}

// Somebody who steps through the lines draws the same ones again and again.
let folded = {};
function rowsOf(items, level, round) {
  if (folded.items === items && folded.level === level && folded.round === round) return folded;
  const lines = items.filter((i) => i.kind === 'console');
  const counts = {};
  for (const i of lines) counts[i.level] = (counts[i.level] ?? 0) + times(i);
  const rows = fold(level ? lines.filter((i) => i.level === level) : lines);
  folded = { items, level, round, rows, counts };
  return folded;
}

function text(i) {
  const [first, ...more] = i.value.split('\n');
  return [
    !!i.indent && el('i', { class: 'indent', width: `${Math.min(i.indent, DEEPEST) * INDENT}px` }),
    first.slice(0, 1000),
    more.length > 0 && el('span', { class: 'soft' }, `  ↵ ${count(more.length)}`),
    i.isHandled && el('span', { class: 'soft' }, '  handled later'),
    i.isPrevented && el('span', { class: 'soft' }, '  default prevented'),
  ];
}
// Opens the source. The row itself opens the line.
function link(app, who) {
  if (who?.script === undefined) return spot(who);
  const open = (e) => {
    e.stopPropagation();
    app.code(who);
  };
  return el('button', { type: 'button', class: 'link', tabindex: '-1', title: who.url, onclick: open }, spot(who));
}

export function consoleLines(app, items) {
  const wanted = app.state.level;
  const { rows, counts } = rowsOf(items, wanted, app.marks.round);
  const all = Object.values(counts).reduce((n, one) => n + one, 0);
  const isNarrow = app.room < 500;
  const choices = [['', 'All'], ...Object.entries(LEVELS).filter(([level]) => counts[level] || level === wanted)].map(
    ([level, title]) => [title, level === wanted, () => app.set({ level }), level ? (counts[level] ?? 0) : all],
  );
  return el(
    'div',
    { class: 'whole' },
    viewBar(app, 'console', choices, `${count(rows.length)} rows`),
    grid(app, 'console', {
      rows,
      empty: 'No lines of this level',
      attributes: ({ i, more }) => ({
        'data-id': i.id,
        chosen: app.state.chosen === i.id || more?.has(app.state.chosen),
        'data-mark': markOf(app.marks.of(i)),
        'data-level': i.level,
      }),
      columns: [
        {
          key: 't',
          title: 't (s)',
          width: isNarrow ? '44px' : '76px',
          num: true,
          soft: true,
          value: (r) => r.at,
          text: (r) => since(r.at, app.start, isNarrow ? 2 : 4),
        },
        {
          key: 'level',
          title: 'Level',
          width: isNarrow ? '16px' : '58px',
          value: (r) => Object.keys(LEVELS).indexOf(r.i.level),
          text: (r) => r.i.level,
          cell: (r) => el('span', {}, el('span', { class: 'dot' }), !isNarrow && r.i.level),
        },
        { key: 'method', title: 'Method', width: '80px', soft: true, extra: true, value: (r) => r.i.name },
        {
          key: 'text',
          title: 'Text',
          width: 'minmax(0, 3.4fr)',
          value: (r) => r.i.value,
          cell: (r) => el('span', {}, ...text(r.i)),
        },
        {
          key: 'n',
          title: '×',
          about: 'How often the same line came in a row',
          width: isNarrow ? '34px' : '46px',
          num: true,
          value: (r) => r.n,
          text: (r) => (r.n > 1 ? count(r.n) : ''),
        },
        ...markColumn(app, (r) => app.marks.of(r.i)),
        { key: 'fn', title: 'Function', width: 'minmax(0, 110px)', from: 900, value: (r) => fnOf(r.i.who) },
        {
          key: 'src',
          title: 'Location',
          width: 'minmax(0, 1fr)',
          soft: true,
          value: (r) => spot(r.i.who),
          cell: (r) => link(app, r.i.who),
        },
        { key: 'pid', title: 'Pid', width: '44px', num: true, soft: true, extra: true, value: (r) => r.i.pid },
        { key: 'worker', title: 'Worker', width: '120px', soft: true, extra: true, value: (r) => r.i.worker ?? '' },
      ],
    }),
  );
}

// --- One line: what was given to the console, to be opened as far as it was seen

const isOpen = (v) => insideOf(v).list.length > 0;
function toCode(app, v, places) {
  const [script, offset] = v.at ?? [];
  const id = places[script]?.script;
  if (id === undefined) return undefined;
  const open = (e) => {
    e.preventDefault();
    app.code({ script: id, offset });
  };
  return el('button', { type: 'button', class: 'link', onclick: open }, 'source');
}
function branch(app, name, v, places) {
  const more = v?.k === 'function' && toCode(app, v, places);
  const row = [name !== undefined && el('span', { class: 'soft' }, `${name}: `), brief(v), more && ' ', more].filter(
    Boolean,
  );
  const frames = v?.k === 'error' ? (v.s ?? []) : [];
  if (!isOpen(v) && !frames.length) return el('div', { class: 'leaf' }, ...row);
  const inside = el('div', { class: 'tree' });
  const node = el('details', { class: 'branch' }, el('summary', {}, ...row), inside);
  node.addEventListener('toggle', () => {
    if (!node.open || inside.childElementCount) return;
    const { list, more: unseen } = insideOf(v);
    inside.replaceChildren(
      ...frames.map((frame) => frameOf(app, whoAt(frame, places))),
      ...list.map(([key, value]) => branch(app, key, value, places)),
      ...(unseen > 0 ? [el('p', { class: 'soft' }, `${count(unseen)} more, not recorded`)] : []),
    );
  });
  return node;
}
function frameOf(app, who) {
  const place = who.script === undefined ? spot(who) : undefined;
  return el('div', { class: 'leaf' }, `at ${fnOf(who)} `, place ?? linkTo(app, who));
}
const linkTo = (app, who) =>
  el('button', { type: 'button', class: 'link', title: who.url, onclick: () => app.code(who) }, spot(who));

/** Fills `box` with the whole text of a line and with its values. */
export async function showLogged(box, item, { app, ask, section }) {
  const isLong = item.value.length > 80 || item.value.includes('\n');
  const text = isLong ? section('Text', el('pre', { class: 'code logged' }, item.value)) : [];
  box.replaceChildren(...text);
  if (item.left) return;
  const { values = [], places = {}, error } = await ask({ ask: 'logged', id: item.id });
  const unseen = item.unseen && el('p', { class: 'soft' }, `${count(item.unseen)} more, not recorded`);
  const tree = el('div', { class: 'tree' }, ...values.map((v) => branch(app, undefined, v, places)), unseen);
  if (error) box.append(...section('Values', el('p', { class: 'soft' }, error)));
  else if (values.length) box.append(...section('Values', tree));
}
