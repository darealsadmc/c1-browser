// Two runs of a page beside each other: the choice of runs, the table, and one row in detail. The work is in
// src/run-diff.js.
import { bytes, clock, count, el, fnOf, host, since, spot } from './format.js';
import { back } from './detail.js';
import { firstApart } from './first-apart.js';
import { grid } from './grid.js';
import { viewBar } from './views.js';

const SIGN = { changed: '~', gone: '−', added: '+' };
const ONLY = { changed: 'Changed', gone: 'Only A', added: 'Only B' };
const ONLY_NARROW = { changed: 'Changed', gone: '− A', added: '+ B' }; // With the sign of the rows

const runName = (r) => `#${r.n}  ${host(r.url)}  ${clock(r.since).slice(0, 8)}  ${count(r.events)} events`;

// Runs of this recording for A; for B also those of the other recording, kept ones, and a file.
function choices(app, { runs, other, kept, wanted }, ...more) {
  const options = (list, side, chosen) =>
    list.map((r) =>
      el(
        'option',
        { value: `${side} ${r.n}`, selected: chosen === `${side} ${r.n}` },
        [side === 'other' && other.name, runName(r)].filter(Boolean).join('  '),
      ),
    );
  const groupOf = (label, list) => list.length > 0 && el('optgroup', { label }, ...list);
  const a = `here ${wanted.a}`;
  const b = `${wanted.isOther ? 'other' : 'here'} ${wanted.b}`;
  return el(
    'div',
    { class: 'runs', 'data-key': 'runs' },
    el(
      'label',
      {},
      el('b', {}, 'A'),
      el(
        'select',
        { 'aria-label': 'Run A', 'data-side': 'a', onchange: (e) => app.runs('a', e.target.value) },
        ...options(runs, 'here', a),
      ),
    ),
    el(
      'label',
      {},
      el('b', {}, 'B'),
      el(
        'select',
        { 'aria-label': 'Run B', 'data-side': 'b', onchange: (e) => app.runs('b', e.target.value) },
        !wanted.b && el('option', { value: '', selected: true }, 'Choose a run'),
        other && groupOf(other.name, options(other.runs, 'other', b)),
        groupOf(
          'This recording',
          options(
            runs.filter((r) => r.n !== wanted.a),
            'here',
            b,
          ),
        ),
        groupOf(
          'Kept recordings',
          (kept ?? []).map((r) => el('option', { value: `kept ${r.name}` }, `${r.name}  ${bytes(r.size)}`)),
        ),
        el('option', { value: 'file' }, 'File…'),
      ),
    ),
    ...more,
  );
}

const columns = (app) => {
  const isNarrow = app.room < 500;
  return [
    {
      key: 't',
      title: 't A (s)',
      width: isNarrow ? '52px' : '72px',
      num: true,
      soft: true,
      value: (r) => r.at,
      text: (r) => (r.sinceA === undefined ? '' : since(r.sinceA, 0, isNarrow ? 2 : 4)),
    },
    {
      key: 'tb',
      title: 't B (s)',
      width: '72px',
      num: true,
      soft: true,
      from: 900,
      value: (r) => r.sinceB ?? null,
      text: (r) => (r.sinceB === undefined ? '' : since(r.sinceB, 0)),
    },
    {
      key: 'is',
      title: '±',
      width: '22px',
      value: (r) => r.is,
      text: (r) => SIGN[r.is],
      cell: (r) => el('b', { class: 'sign' }, SIGN[r.is]),
    },
    { key: 'op', title: 'Op', width: '78px', from: 560, value: (r) => r.op },
    { key: 'target', title: 'Target', width: 'minmax(0, 1fr)', value: (r) => r.target, apart: (r) => r.target },
    { key: 'a', title: 'A', about: 'Arguments → result in run A', width: 'minmax(0, 1fr)', value: (r) => r.a ?? '' },
    {
      key: 'b',
      title: 'B',
      about: 'Arguments → result in run B',
      width: 'minmax(0, 1fr)',
      value: (r) => [r.unseen && `≠ ${r.unseen}`, r.b].filter(Boolean).join('  '),
    },
    { key: 'src', title: 'Location', width: 'minmax(0, 180px)', soft: true, from: 760, value: (r) => spot(r.who) },
    {
      key: 'fn',
      title: 'Function',
      width: 'minmax(0, 110px)',
      soft: true,
      from: 1100,
      value: (r) => (r.who ? fnOf(r.who) : ''),
    },
    { key: 'lane', title: 'Thread', width: 'minmax(0, 120px)', soft: true, extra: true, value: (r) => r.lane },
  ];
};

// To where the runs part, which is what most people come for.
function jumps(app, { first }) {
  const jump = (n, text, title) =>
    el(
      'button',
      { class: 'plain', type: 'button', title, disabled: n === undefined, onclick: () => app.runRow(n) },
      text,
    );
  return el(
    'div',
    { class: 'jumps', 'data-key': 'jumps' },
    jump(first.value, 'First value', 'The first call that gave something else'),
    jump(first.path, 'First path', 'The first call that only one run made'),
  );
}

function table(app, { rows, lanes, hidden, elsewhere }, { only, all }) {
  const fits = rows.filter((r) => (all || !r.restless) && (!only || r.is === only));
  const amount = (is) => rows.filter((r) => r.is === is && (all || !r.restless)).length;
  const chips = [
    ['All', !only, () => app.runDiff({ only: '' }), rows.filter((r) => all || !r.restless).length],
    ...Object.entries(app.room < 500 ? ONLY_NARROW : ONLY).map(([is, title]) => [
      title,
      only === is,
      () => app.runDiff({ only: is }),
      amount(is),
    ]),
  ];
  const same = lanes.reduce((n, l) => n + l.same, 0);
  const clocks = el(
    'button',
    {
      class: 'plain',
      type: 'button',
      'aria-pressed': String(!!all),
      title:
        'Clocks, random numbers, the mouse, headers such as date, and requests that changed places with calls of other tasks: these differ in any two runs',
      onclick: () => app.runDiff({ all: !all }),
    },
    'Clocks',
  );
  return [
    viewBar(
      app,
      'runs',
      chips,
      `${count(same)} the same${elsewhere ? ` (${count(elsewhere)} from another place in code)` : ''}${app.narrowed() ? ' before the filter' : ''}${hidden ? `  ${count(hidden)} more rows` : ''}`,
      clocks,
    ),
    grid(app, 'runs', {
      rows: fits,
      empty: 'No difference',
      attributes: (r) => ({ 'data-run': r.n, 'data-is': r.is, chosen: app.state.chosen === `run ${r.n}` }),
      columns: columns(app),
    }),
  ];
}

export function diffView(app, source, result, state) {
  const { done, isAsking, error } = state;
  const wait = isAsking && (done === undefined ? 'Comparing' : `Reading ${Math.round(done * 100)} %`);
  return [
    choices(app, source, result && jumps(app, result)),
    result && !isAsking
      ? null
      : el('p', { class: error ? 'bad empty' : 'soft empty', 'data-key': 'wait' }, error || wait || ''),
    ...(result ? table(app, result, state) : []),
  ].filter(Boolean);
}

const said = (value) =>
  Array.isArray(value) && value.every((v) => typeof v === 'string') ? value.join('\n') : asText(value);
const asText = (value) =>
  value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 1);
const SUM = /^\d+ bytes, md5 /; // Every letter of a checksum differs, which says nothing
// Both sides with the first letter that is another one marked.
function marked(title, x, y) {
  const sides = !SUM.test(x) && x && y && firstApart(x, y, / from byte \d+$/.test(title));
  if (!sides) return [[x], [y]];
  // Neither the end of a text nor a new line can be seen by itself.
  const unseen = { '': 'Ends here', '\n': 'New line' };
  return sides.map(([before, letter, after]) => [
    before,
    el('mark', { class: unseen[letter] && 'end', title: unseen[letter] }, letter),
    after,
  ]);
}
// One row: both sides in full.
export function runDetail(box, { is, op, target, a, b, more = [] }, { app, choose, close, isOther }) {
  const line = (title, of, isApart) => {
    const [x, y] = [a, b].map((s) => (s ? said(of(s)) : ''));
    const differs = x !== y && !isApart && a && b;
    const [left, right] = differs ? marked(title, x, y) : [[x], [y]];
    return (
      (x || y) &&
      el(
        'tr',
        { class: differs ? 'differs' : undefined },
        el('th', {}, title),
        el('td', {}, ...left),
        el('td', {}, ...right),
      )
    );
  };
  const stack = ({ stack: frames = [] }) => frames.map((who) => `${fnOf(who)} ${spot(who)}`).join('\n');
  const open = (side, title, isHere) =>
    side && isHere && el('button', { class: 'plain', type: 'button', onclick: () => choose(side.id) }, title);
  const code = a?.who && app.small(a.who);
  box.replaceChildren(
    back(close),
    el('h2', { title: target }, `${SIGN[is]} ${op} ${target}`),
    el('div', { class: 'orders' }, ...[open(a, 'Open A', true), open(b, 'Open B', !isOther)].filter(Boolean)),
    el(
      'table',
      { class: 'sides' },
      el('thead', {}, el('tr', {}, el('th', {}), el('th', {}, 'A'), el('th', {}, 'B'))),
      el(
        'tbody',
        {},
        ...[
          line('event', (s) => String(s.id), true),
          line('t', (s) => `${since(s.since, 0)} s`, true),
          line('calls', (s) => (s.calls > 1 ? `≥${count(s.calls)}` : '')),
          line('arguments', (s) => s.args?.join('\n')),
          line('result', (s) => s.values.join('\n')),
          line('status', (s) => s.status),
          line('url', (s) => s.url),
          ...more.map(([name, x, y]) => line(name, (s) => (s === a ? x : y))),
          line('location', (s) => (s.who ? `${fnOf(s.who)} ${spot(s.who)}` : '')),
          line('stack', stack),
        ].filter(Boolean),
      ),
    ),
    ...(code?.length ? [el('h3', {}, 'Code of A'), ...code] : []),
  );
  box.scrollTop = 0;
}
