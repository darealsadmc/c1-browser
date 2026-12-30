// Where the boxes of a call graph go: callers left of what they call, as few crossing lines as a few sweeps can
// manage. Only numbers go
// in and out, so it can be tested without a page.

// Calls in a circle have no left and right. Following every call once, those that lead back to a function still being
// followed are
// marked, and do not count for the columns.
export function backEdges(keys, out) {
  const state = new Map();
  const back = new Set();
  for (const root of keys) {
    if (state.has(root)) continue;
    const path = [{ key: root, next: 0 }];
    state.set(root, 'open');
    while (path.length) {
      const top = path.at(-1);
      const edge = out.get(top.key)[top.next++];
      if (!edge) {
        state.set(top.key, 'done');
        path.pop();
      } else if (state.get(edge.to) === 'open') back.add(edge);
      else if (!state.has(edge.to)) {
        state.set(edge.to, 'open');
        path.push({ key: edge.to, next: 0 });
      }
    }
  }
  return back;
}

export function columnsOf(keys, edges) {
  const column = new Map(keys.map((k) => [k, 0]));
  const waiting = new Map(keys.map((k) => [k, 0]));
  for (const e of edges) waiting.set(e.to, waiting.get(e.to) + 1);
  const ready = keys.filter((k) => !waiting.get(k));
  const out = Map.groupBy(edges, (e) => e.from);
  for (const key of ready) {
    for (const { to } of out.get(key) ?? []) {
      column.set(to, Math.max(column.get(to), column.get(key) + 1));
      waiting.set(to, waiting.get(to) - 1);
      if (!waiting.get(to)) ready.push(to);
    }
  }
  return column;
}

// Functions that have nothing to do with each other, in the order of their first one.
function partsOf(keys, edges) {
  const part = new Map(keys.map((k) => [k, k]));
  const rootOf = (k) => {
    let root = k;
    while (part.get(root) !== root) root = part.get(root);
    part.set(k, root);
    return root;
  };
  for (const e of edges) part.set(rootOf(e.from), rootOf(e.to));
  return [...Map.groupBy(keys, rootOf).values()];
}

// nodes: { key }, edges: { from, to }, in the order that decides when nothing else does. Gives back key -> { x, y }
// of the upper left
// corner, the size of the whole, and which edges lead back.
export function layout(nodes, edges, { width = 190, height = 34, gapX = 60, gapY = 10, sweeps = 6 } = {}) {
  const size = { width, height, gapX, gapY, sweeps };
  const all = { places: new Map(), back: new Set(), width: 0, height: 0 };
  const parts = partsOf(nodes.map((n) => n.key), edges); // prettier-ignore
  const partOf = new Map(parts.flatMap((keys, n) => keys.map((k) => [k, n])));
  const lines = Map.groupBy(edges, (e) => partOf.get(e.from));
  for (const [n, keys] of parts.entries()) {
    const one = layoutPart(keys, lines.get(n) ?? [], size);
    const top = n ? all.height + 2 * gapY : 0;
    for (const [k, { x, y }] of one.places) all.places.set(k, { x, y: y + top });
    for (const e of one.back) all.back.add(e);
    all.width = Math.max(all.width, one.width);
    all.height = top + one.height;
  }
  return all;
}

function layoutPart(keys, edges, { width, height, gapX, gapY, sweeps }) {
  const others = edges.filter((e) => e.from !== e.to);
  const out = new Map(keys.map((k) => [k, []]));
  for (const e of others) out.get(e.from).push(e);
  const back = backEdges(keys, out);
  const column = columnsOf(keys, others.filter((e) => !back.has(e))); // prettier-ignore
  const columns = [];
  for (const k of keys) (columns[column.get(k)] ??= []).push(k);
  const near = { left: new Map(keys.map((k) => [k, []])), right: new Map(keys.map((k) => [k, []])) };
  for (const { from, to } of others) {
    const [a, b] = column.get(from) < column.get(to) ? [from, to] : [to, from];
    near.left.get(b).push(a);
    near.right.get(a).push(b);
  }
  const y = new Map();
  const step = height + gapY;
  columns.forEach((list) => list.forEach((k, n) => y.set(k, n * step)));
  // Each function goes to the middle of its neighbours, in turns from the left and from the right.
  for (let sweep = 0; sweep < sweeps; sweep++) {
    const forward = sweep % 2 === 0;
    for (const list of forward ? columns : columns.toReversed()) {
      const wish = new Map();
      for (const k of list) {
        const all = near[forward ? 'left' : 'right'].get(k);
        wish.set(k, all.length ? all.reduce((n, o) => n + y.get(o), 0) / all.length : y.get(k));
      }
      list.sort((a, b) => wish.get(a) - wish.get(b));
      let free = -Infinity;
      for (const k of list) {
        const at = Math.max(wish.get(k), free);
        y.set(k, at);
        free = at + step;
      }
    }
  }
  const least = Math.min(0, ...y.values());
  const places = new Map(keys.map((k) => [k, { x: column.get(k) * (width + gapX), y: Math.round(y.get(k) - least) }]));
  return {
    places,
    back,
    width: columns.length * (width + gapX) - gapX,
    height: Math.max(0, ...[...places.values()].map((p) => p.y)) + height,
  };
}
