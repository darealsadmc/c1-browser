// How a value of a VM was made, as a tree: the instruction that made it on top, and below each one what went into it.

/**
 * Rows for the steps of an answer to `origin`, all as positions: { made, depth, also } for `made[...]`, or { end, depth
 * }
 * for `ends[...]`. What a value was mostly made of stays at the same depth below it, and everything else stands
 * before that, one deeper. So a hash over a long text is as deep as a few branches and not as it has rounds. An
 * instruction that went into several others stands below the first one, and the others name it in `also`.
 */
export function treeOf(made, ends) {
  if (!made.length) return [];
  const [parent, order] = [new Map([[0, -1]]), []];
  const children = made.map(() => []);
  const also = made.map(() => []);
  const left = [[0, -1]];
  while (left.length) {
    const [n, from] = left.pop();
    if (from >= 0 && parent.has(n)) {
      also[from].push(n);
      continue;
    }
    parent.set(n, from);
    order.push(n);
    if (from >= 0) children[from].push(n);
    for (const next of made[n].of.made.toReversed()) left.push([next, n]);
  }
  const size = made.map(() => 1);
  for (const n of order.toReversed()) if (parent.get(n) >= 0) size[parent.get(n)] += size[n];

  const rows = [];
  const todo = [[0, 0]];
  while (todo.length) {
    const [n, depth] = todo.pop();
    rows.push({ made: n, depth, also: also[n] });
    for (const end of made[n].of.ends) if (ends[end].kind !== 'constant') rows.push({ end, depth: depth + 1 });
    const bySize = children[n].toSorted((a, b) => size[a] - size[b]);
    if (bySize.length) todo.push([bySize.pop(), depth]);
    for (const child of bySize.toReversed()) todo.push([child, depth + 1]);
  }
  return rows;
}
