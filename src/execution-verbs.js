// What code did, for an agent: the numbered tree of tasks, functions and steps, who called whom, and the exact stacks.
// The same rows as the Execution view. Part of the harness in verbs.js.
import { callGraph, executionTree, stackGroups } from './execution.js';
import { itemLine } from './follow.js';
import { by, step } from './overview.js';
import { choosePages } from './pages-of.js';

const APIS = 12; // Names listed for one stack
const FRAMES = 40;
const CALLS = 30;
const SITES = 8;

const first = (list, n) => ({ items: list.slice(0, n), ...(list.length > n && { left_out: list.length - n }) });

export function scriptAt(opened, number) {
  const script = opened.session.scripts.find((s) => opened.scriptOf(s).script === number);
  if (!script) throw new Error(`No script ${number}; see scripts`);
  if (script.veiled) throw new Error('The person has hidden this site from agents');
  return script;
}
// A place in code with the number of its script, which other verbs take.
export function placed(opened, who) {
  const script = opened.session.scripts[who.script];
  return { ...(script && { script: opened.scriptOf(script).script }), who: by(who) };
}

function treeRows(opened, items, { script, depth = Infinity, row: inside }) {
  const rows = executionTree(items, { script }).map((r, n) => ({ ...r, row: n + 1 }));
  const top = inside === undefined ? undefined : rows[inside - 1];
  if (inside !== undefined && !top) throw new Error(`There is no row ${inside}; the tree has ${rows.length}`);
  const part = top ? rows.slice(inside - 1, inside + top.size) : rows;
  const deepest = (top?.depth ?? 0) + depth;
  const itemAt = (id) => opened.session.items[id - 1];
  const told = (r) => {
    const place = { row: r.row, depth: r.depth };
    if (r.type === 'step') return itemLine(opened, itemAt(r.id), place);
    const count = { events: r.steps, rows: r.size };
    if (r.type === 'function') return { ...place, ...count, ...placed(opened, r.who), ...(r.from && { at: r.from }) };
    const because = r.reason ? { because: step({ what: r.reason, who: r.by }) } : {};
    const worker = r.worker ? { worker: r.worker } : {};
    return {
      ...place,
      ...count,
      ms: Math.round(r.at - opened.started),
      ...(r.ms && { ran_ms: r.ms }),
      ...worker,
      ...because,
    };
  };
  return { list: part.filter((r) => r.depth <= deepest), told, about: { rows: rows.length } };
}

function graphRows(opened, items, { script }) {
  const { nodes, edges } = callGraph(items, { script });
  const numbers = new Map(nodes.map((n, k) => [n.key, k + 1]));
  const out = Map.groupBy(edges, (e) => e.from);
  const edgeOf = ({ to, n, sites }) => ({
    row: numbers.get(to),
    events: n,
    at: sites.slice(0, SITES),
    ...(sites.length > SITES && { left_out: sites.length - SITES }),
  });
  const callsFrom = (node) => {
    const list = out.get(node.key) ?? [];
    list.sort((a, b) => b.n - a.n || numbers.get(a.to) - numbers.get(b.to));
    return first(list.map(edgeOf), CALLS);
  };
  const told = (n) => ({
    row: numbers.get(n.key),
    ...placed(opened, n.who),
    events: n.steps,
    own: n.own,
    sends: n.sends,
    calls: callsFrom(n),
  });
  return { list: nodes, told, about: { functions: nodes.length, edges: edges.length } };
}

function stackRows(opened, items, { script }) {
  const groups = stackGroups(items, { script }).sort((a, b) => b.events.length - a.events.length);
  const eventAt = (id) => opened.eventOf(opened.session.items[id - 1]);
  const told = (g) => ({
    events: g.events.length,
    first_event: eventAt(g.events[0]),
    last_event: eventAt(g.events.at(-1)),
    at_least: g.calls,
    apis: g.apis.slice(0, APIS),
    ...(g.apis.length > APIS && { apis_left_out: g.apis.length - APIS }),
    ...(g.sends.length && { sends: g.sends.length, sent: g.up }),
    stack: first(g.stack.map((who) => placed(opened, who)), FRAMES), // prettier-ignore
  });
  return { list: groups, told, about: { stacks: groups.length } };
}

const HOW = { tree: treeRows, graph: graphRows, stacks: stackRows };

export function execution(opened, { how, page, script, from_ms: from = 0, to_ms: to = Infinity, ...o }) {
  const { limit = 60, after = 0 } = o;
  if (how !== 'tree' && (o.depth !== undefined || o.row !== undefined))
    throw new Error('depth and row are for the tree');
  const { items, leftOut } = choosePages(opened, page);
  const chosen = items.filter((i) => i.at - opened.started >= from && i.at - opened.started < to);
  const about = { ...o, script: script === undefined ? undefined : scriptAt(opened, script).id };
  const { list, told, about: totals } = HOW[how](opened, chosen, about);
  const end = after + limit;
  return {
    ...totals,
    ...leftOut,
    total: list.length,
    items: list.slice(after, end).map(told),
    ...(list.length > end && { more: `after: ${end}` }),
  };
}

export function executionVerbs({ int, open, recording }) {
  return {
    execution: {
      about:
        'What code did, from the call stacks recorded with every event. tree: tasks in order of time, the functions in them and each step; row numbers can be opened again with row, and depth 0 lists only the tasks. graph: every function with its callees; calls.row is the row of the callee. stacks: events grouped by exact stack. events counts recorded events, own those a function made itself, at_least calls. A function that led to no event is not here.',
      args: ['recording', 'how'],
      need: ['recording', 'how'],
      props: {
        recording,
        how: { type: 'string', enum: Object.keys(HOW), description: 'tree, graph or stacks' },
        page: int('Only this page, by its number'),
        script: int('Only what this script had a part in, by its number from scripts'),
        from_ms: int('Milliseconds since the start, included. Default 0', 0),
        to_ms: int('Milliseconds since the start, not included. Default the end', 0),
        row: int('tree: only this row and what is inside it'),
        depth: int('tree: how many levels to show, 0 for the first alone. Default all', 0, 1000),
        limit: int('Maximum rows, default 60', 1, 1000),
        after: int('Leave out this many rows, to read on', 0),
      },
      run: ({ recording: source, ...o }) => execution(open(source), o),
    },
  };
}
