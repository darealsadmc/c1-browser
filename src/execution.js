// What code really did, in order: a numbered tree of tasks, functions and steps, the graph of who called whom, and
// the events grouped
// by the exact stack behind them. All of it comes from the call stacks the engine recorded with every event, so a
// function that never
// led to an event is not here, and repeated calls from one place cannot be told from one long call.

// Where an event stands among everything its thread wrote. Requests are written by another process, so they bring the
// place of the ask.
const placeOf = (item) => item.asked ?? item.mark;
const threadOf = (item) => placeOf(item)?.slice(0, 2).join(':') ?? '';
const spotOf = (who) => `${who.script ?? who.url}:${who.line}:${who.column}`;
// Two frames are of the same function when its text is the same. Without that, its name and script have to do.
export const functionKey = (who) => `${who.script ?? who.url}:${who.range ? who.range.join('-') : (who.fn ?? '')}`;
const wasScript = (who, script) => (typeof script === 'number' ? who.script === script : who.url === script);

const KINDS = new Set(['take', 'send', 'store', 'message', 'wasm']);
// The answer to a promise has the stack of the question, but nobody was running when it came.
export const isStep = (item) =>
  KINDS.has(item.kind) && item.stack?.length > 0 && item.how !== 'kept reading' && !item.how?.startsWith('was ');

// From the outermost caller in. With a script, from where that script comes in; null when it has no part in the
// event.
function framesOf(item, script) {
  const frames = item.stack.toReversed();
  if (script === undefined) return frames;
  const first = frames.findIndex((who) => wasScript(who, script));
  return first < 0 ? null : frames.slice(first);
}

// What started a task, which is what is left of the reasons after the callers.
const CALLS =
  /^(called from|sent by$|a script (called|read|set|asked|added|used|sent)|more callers|a message arrived$)/;
function reasonOf(item) {
  const why = (item.why ?? []).filter((s) => s.what || s.gap);
  const at = why.findIndex((s) => !CALLS.test(s.what ?? s.gap));
  if (at < 0) return { reason: '' };
  // A timer names the code that set it in the step after it.
  const by = why.slice(at, at + 2).find((s) => s.who)?.who;
  return { reason: why[at].what ?? why[at].gap, ...(by && { by }) };
}

// The events that ran code, thread by thread in the exact order they were written, and the threads' tasks in order of
// time.
function tasksOf(items, script) {
  const threads = Map.groupBy(
    items
      .filter(isStep)
      .map((item) => ({ item, frames: framesOf(item, script) }))
      .filter((e) => e.frames),
    (e) => threadOf(e.item),
  );
  const tasks = [];
  for (const [thread, events] of threads) {
    events.sort((a, b) => placeOf(a.item)[2] - placeOf(b.item)[2]);
    let task;
    for (const e of events) {
      if (!task || task.id !== e.item.task) {
        task = { id: e.item.task, thread, worker: e.item.worker, events: [] };
        tasks.push(task);
      }
      task.events.push(e);
    }
  }
  // A request's time is that of the network process, so the clock of a task is its earliest event.
  for (const t of tasks) t.at = t.events.reduce((n, e) => Math.min(n, e.item.at), Infinity);
  return tasks.sort((a, b) => a.at - b.at || a.events[0].item.id - b.events[0].item.id);
}

// Rows in the order they are read. `size` is how many of the rows after a row are inside it.
//   { type: 'task', depth, size, steps, key, at, ms, reason, by, worker, thread }     by: who set the timer, sent the
//   message...
//   { type: 'function', depth, size, steps, key, name, who, from }     name: the same for every call of it; from: the
//   line and column it was called at
//   { type: 'step', depth, size: 0, key, n, id }                 n counts from 1, id is the event
export function executionTree(items, { script } = {}) {
  const spent = new Map();
  for (const i of items) if (i.kind === 'run' && i.task) spent.set(i.task, (spent.get(i.task) ?? 0) + i.ms);
  const rows = [];
  let n = 0;
  for (const task of tasksOf(items, script)) {
    const [{ item: first }] = task.events;
    const top = {
      type: 'task',
      depth: 0,
      size: 0,
      steps: 0,
      key: `${first.id}:0`,
      at: task.at,
      ms: spent.get(task.id),
    };
    Object.assign(top, { ...reasonOf(first), thread: task.thread, ...(task.worker && { worker: task.worker }) });
    const open = [{ row: top, at: rows.push(top) - 1 }];
    const close = (depth) => {
      while (open.length > depth) {
        const { row, at } = open.pop();
        row.size = rows.length - 1 - at;
      }
    };
    for (const { item, frames } of task.events) {
      let same = 0;
      const callAt = (k) => (k ? spotOf(frames[k - 1]) : '');
      const names = frames.map((who, k) => `${callAt(k)}>${functionKey(who)}`);
      while (same < names.length && open[same + 1]?.name === names[same]) same++;
      close(same + 1);
      for (let k = same; k < names.length; k++) {
        const caller = frames[k - 1];
        const row = {
          type: 'function',
          depth: k + 1,
          size: 0,
          steps: 0,
          key: `${item.id}:${k + 1}`,
          name: functionKey(frames[k]),
          who: frames[k],
        };
        if (caller) row.from = `${caller.line}:${caller.column}`;
        open.push({ row, at: rows.push(row) - 1, name: names[k] });
      }
      for (const { row } of open) row.steps++;
      n++;
      rows.push({ type: 'step', depth: frames.length + 1, size: 0, key: `${item.id}`, n, id: item.id });
    }
    close(0);
  }
  return rows;
}

// Functions and who called whom. `steps` of a function counts events with it anywhere on the stack, `own` those it
// made itself.
export function callGraph(items, { script, most = Infinity } = {}) {
  const nodes = new Map();
  const edges = new Map();
  for (const item of items) {
    const frames = isStep(item) && framesOf(item, script);
    if (!frames) continue;
    const met = new Set();
    frames.forEach((who, k) => {
      const key = functionKey(who);
      if (!nodes.has(key)) nodes.set(key, { key, who, own: 0, steps: 0, sends: 0, first: item.id });
      const node = nodes.get(key);
      if (!met.has(key)) node.steps++;
      if (!met.has(key) && item.kind === 'send') node.sends++;
      if (k === frames.length - 1) node.own++;
      if (k) {
        const from = functionKey(frames[k - 1]);
        const name = `${from}>${key}`;
        const edge = edges.get(name) ?? { from, to: key, n: 0, sites: new Set() };
        if (!met.has(name)) edge.n++;
        edge.sites.add(`${frames[k - 1].line}:${frames[k - 1].column}`);
        edges.set(name, edge);
        met.add(name);
      }
      met.add(key);
    });
  }
  const kept = [...nodes.values()].sort((a, b) => b.steps - a.steps || a.first - b.first).slice(0, most);
  const keys = new Set(kept.map((x) => x.key));
  const between = [...edges.values()].filter((e) => keys.has(e.from) && keys.has(e.to));
  return { nodes: kept, edges: between.map((e) => ({ ...e, sites: [...e.sites] })), left: nodes.size - kept.length };
}

// One row for each exact stack: every function with the line and column it stood at.
export function stackGroups(items, { script } = {}) {
  const groups = new Map();
  for (const item of items) {
    if (!isStep(item) || !framesOf(item, script)) continue;
    const key = item.stack.map(spotOf).join('<');
    const group = groups.get(key) ?? {
      key,
      stack: item.stack,
      events: [],
      calls: 0,
      apis: new Set(),
      sends: [],
      up: 0,
    };
    group.events.push(item.id);
    if (item.kind === 'take') {
      group.calls += item.count ?? 1;
      group.apis.add(item.name);
    } else if (item.kind === 'send') {
      group.sends.push(item.id);
      group.up += item.sent ?? 0;
    }
    groups.set(key, group);
  }
  return [...groups.values()].map((g) => ({ ...g, apis: [...g.apis] }));
}
