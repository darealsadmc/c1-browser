// What code really did: every recorded step in its exact order inside the functions that led to it, the same as a
// graph, and grouped by
// the exact stack. The rows come from the worker, see src/execution.js.
import { bytes, codeName, count, el, file, fnOf, millis, opOf, resultOf, since, spot, targetOf } from './format.js';
import { fitGraph } from './graph.js';
import { grid } from './grid.js';
import { viewBar } from './views.js';

const PARTS = [['tree', 'Tree'], ['graph', 'Graph'], ['stacks', 'Stacks']]; // prettier-ignore
const INDENT = 9;
const MARGIN = 0.22; // The part of the view that moving rows in may use up

const threadName = (row) => (row.worker ? `worker ${file(row.worker)}` : '');

// The rows whose parents are all open. A closed one is passed over with everything in it.
function openRows(rows, closed) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    out.push(rows[i]);
    if (closed.has(rows[i].key)) i += rows[i].size;
  }
  return out;
}

const DRAW = {
  task: (r) => [
    el('b', {}, r.reason || 'task'),
    r.by && el('span', { class: 'soft' }, `  ${fnOf(r.by)} ${spot(r.by)}`),
  ],
  function: (r) => [el('span', { class: 'fn' }, fnOf(r.who)), el('span', { class: 'soft' }, `  ${spot(r.who)}`)],
  step: (r, i) => [
    el('span', { class: 'dot', 'data-kind': i.kind }),
    el('span', { class: 'soft' }, `${opOf(i)} `),
    targetOf(i),
  ],
};
const words = (r, item) => {
  if (r.type === 'task') return `${r.reason || 'task'}${r.by ? `  ${fnOf(r.by)} ${spot(r.by)}` : ''}`;
  return r.type === 'function' ? `${fnOf(r.who)}  ${spot(r.who)}` : `${opOf(item(r))} ${targetOf(item(r))}`;
};

function tree(app, rows) {
  const { closed } = app.state;
  const item = (r) => app.item(r.id);
  const turn = (r) => (e) => {
    e.stopPropagation();
    const next = new Set(closed);
    if (!next.delete(r.key)) next.add(r.key);
    app.set({ closed: next });
  };
  const deepest = Math.floor((app.room * MARGIN) / INDENT);
  const line = (r) => {
    const box = el('span', { class: 'node', title: words(r, item) });
    box.style.paddingLeft = `${Math.min(r.depth, deepest) * INDENT}px`;
    const open = !closed.has(r.key);
    if (r.size) {
      const label = open ? 'Close' : 'Open';
      box.append(
        el('button', {
          type: 'button',
          class: 'turn',
          'aria-expanded': String(open),
          'aria-label': label,
          onclick: turn(r),
        }),
      );
    } else box.append(el('span', { class: 'turn' }));
    box.append(...DRAW[r.type](r, r.id && item(r)).filter(Boolean));
    return box;
  };
  const attributes = (r) => {
    if (r.type === 'step') return { 'data-id': r.id, chosen: app.state.chosen === r.id, 'data-type': 'step' };
    if (r.type === 'task') return { 'data-type': 'task' };
    const same = app.state.chosen === `function ${r.name}`;
    return {
      'data-function': r.name,
      'data-row': r.key,
      'data-type': 'function',
      'data-same': same,
      chosen: same && app.state.row === r.key,
    };
  };
  return grid(app, 'tree', {
    rows: openRows(rows, closed).filter((r) => r.type !== 'step' || item(r)),
    fixed: true,
    attributes,
    empty: 'No recorded event with this script on its stack',
    columns: [
      {
        key: 'n',
        title: 'Step',
        about: 'Recorded events in the order their thread wrote them',
        width: '52px',
        num: true,
        soft: true,
        value: (r) => r.n,
      },
      {
        key: 'tree',
        title: 'Task / function / call',
        width: 'minmax(0, 2.6fr)',
        value: (r) => `${' '.repeat(r.depth)}${words(r, item)}`,
        cell: line,
      },
      {
        key: 'value',
        title: 'Arguments → result',
        width: 'minmax(0, 1.2fr)',
        from: 450,
        value: (r) => (r.type === 'step' ? resultOf(item(r)) : threadName(r)),
      },
      {
        key: 'from',
        title: 'Called at',
        about: 'Line and column in the caller',
        width: '92px',
        soft: true,
        from: 1000,
        value: (r) => r.from ?? (r.type === 'step' ? `${item(r).who?.line}:${item(r).who?.column}` : ''),
      },
      {
        key: 'x',
        title: '×',
        about: 'Equal calls this record stands for: repeats are written the 1st, 2nd, 4th, 8th time',
        width: '40px',
        num: true,
        soft: true,
        from: 700,
        value: (r) => (item(r)?.count > 1 ? item(r).count : null),
        text: (r) => (item(r)?.count > 1 ? `×${count(item(r).count)}` : ''),
      },
      {
        key: 'steps',
        title: 'Steps',
        about: 'Recorded events inside',
        width: '52px',
        num: true,
        value: (r) => (r.steps === undefined ? null : r.steps),
        text: (r) => (r.steps === undefined ? '' : count(r.steps)),
      },
      app.isSampled && {
        key: 'ms',
        title: 'CPU',
        width: '60px',
        num: true,
        from: 1000,
        value: (r) => r.ms,
        text: (r) => (r.ms ? millis(r.ms) : ''),
      },
      {
        key: 't',
        title: 't (s)',
        width: '76px',
        num: true,
        soft: true,
        from: 550,
        value: (r) => r.at ?? item(r)?.at,
        text: (r) => (r.type === 'function' ? '' : since(r.at ?? item(r).at, app.start)),
      },
    ].filter(Boolean),
  });
}

const chain = (stack) => stack.map(fnOf).join(' ← ');
function stacks(app, rows) {
  return grid(app, 'stacks', {
    rows,
    sort: ['sends', true],
    attributes: (g) => ({ 'data-stack': g.key, chosen: app.state.chosen === `stack ${g.key}` }),
    empty: 'No recorded event with this script on its stack',
    columns: [
      { key: 'stack', title: 'Stack, innermost first', width: 'minmax(0, 2fr)', value: (g) => chain(g.stack) },
      { key: 'at', title: 'Location', width: 'minmax(0, 1fr)', soft: true, from: 550, value: (g) => spot(g.stack[0]) },
      { key: 'depth', title: 'Depth', width: '44px', num: true, soft: true, from: 700, value: (g) => g.stack.length },
      {
        key: 'apis',
        title: 'APIs',
        width: '40px',
        num: true,
        value: (g) => g.apis.length || null,
        text: (g) => (g.apis.length ? count(g.apis.length) : ''),
      },
      {
        key: 'calls',
        title: 'Calls ≥',
        about: 'Recorded calls; repeats after the 2,000th call of an API on a thread are only in its total',
        width: '58px',
        num: true,
        value: (g) => g.calls || null,
        text: (g) => (g.calls ? count(g.calls) : ''),
      },
      {
        key: 'sends',
        title: 'Req',
        width: '36px',
        num: true,
        value: (g) => g.sends.length || null,
        text: (g) => g.sends.length || '',
      },
      {
        key: 'up',
        title: 'Up',
        width: '64px',
        num: true,
        from: 450,
        value: (g) => g.up || null,
        text: (g) => (g.up ? bytes(g.up) : ''),
      },
      {
        key: 'sha',
        title: 'Body SHA-256',
        about: 'Of the first request body behind this stack; all of them are in the details',
        width: '110px',
        soft: true,
        from: 640,
        value: (g) => g.uploads[0]?.sha256,
        text: (g) => g.uploads.map((u) => u.sha256).join(' '),
        cell: (g) =>
          g.uploads.length
            ? `${g.uploads[0].sha256.slice(0, 10)}${g.uploads.length > 1 ? ` +${g.uploads.length - 1}` : ''}`
            : '',
      },
    ],
  });
}

const FACTS = {
  tree: (rows) => {
    const of = (type) => rows.filter((r) => r.type === type);
    return `${count(of('task').length)} tasks  ${count(new Set(of('function').map((r) => `${r.who.script} ${r.who.range?.[0] ?? r.who.fn}`)).size)} functions  ${count(of('step').length)} steps`;
  },
  graph: (g) =>
    `${count(g.nodes.length)} functions  ${count(g.edges.length)} edges${g.left ? `  ${count(g.left)} with fewer steps not drawn` : ''}`,
  stacks: (rows) => `${count(rows.length)} stacks  ${count(rows.filter((g) => g.sends.length).length)} with requests`,
};

export function execution(app) {
  const { how, focus } = app.state;
  const data = app.traced?.how === how ? app.traced.data : null;
  const choices = PARTS.map(([k, title]) => [title, k === how, () => app.set({ how: k })]);
  const script = app.sources.find((s) => s.id === focus) ?? { id: focus, url: typeof focus === 'string' ? focus : '' };
  const name = focus === null ? null : codeName(script)[0].slice(0, 28);
  const foot = [
    name &&
      el(
        'button',
        {
          class: 'plain cut',
          type: 'button',
          title: `${codeName(script).join('  ')}\nShow all scripts again`,
          onclick: () => app.set({ focus: null }),
        },
        `${name} ×`,
      ),
    how === 'graph' && data && el('button', { class: 'plain', type: 'button', onclick: fitGraph }, 'Fit'),
    how === 'tree' &&
      data &&
      el(
        'button',
        {
          class: 'plain',
          type: 'button',
          onclick: () =>
            app.set({
              closed: app.state.closed.size
                ? new Set()
                : new Set(data.filter((r) => r.depth === (focus === null ? 0 : 1)).map((r) => r.key)),
            }),
        },
        app.state.closed.size ? 'Expand all' : 'Collapse all',
      ),
  ];
  const bar = viewBar(app, how === 'graph' ? null : how, choices, data ? FACTS[how](data) : 'reading stacks', ...foot);
  if (!data) return el('div', { class: 'whole' }, bar);
  if (how === 'graph')
    return el(
      'div',
      { class: 'whole graphs' },
      bar,
      el('div', { class: 'graph-box', 'data-own': true, 'data-key': 'graph' }),
    );
  return el('div', { class: 'whole' }, bar, how === 'tree' ? tree(app, data) : stacks(app, data));
}
