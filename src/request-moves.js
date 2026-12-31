// Which requests a page sent before others in some runs and after them in the last one. Only what scripts of one page
// or worker asked for has an order that the page chose: a parser and two threads run beside each other.

/**
 * runs: for each run its requests in their order, { at: name, target, isScript }. The last one is that with a change.
 * Gives [{ at, places }], a few requests that explain the other order, with their place in each run: "before …". What
 * also changes places between the other runs does so by itself and is left out.
 */
export function movedRequests(runs) {
  const all = runs.map((list) => new Map(list.map((request, n) => [request.at, { ...request, n }])));
  const names = [...all[0].keys()].filter((at) => all.every((run) => run.get(at)?.isScript));
  const [last, ...others] = all.toReversed().map((run) => names.map((at) => run.get(at)));
  const isOneThread = (x, y) => [last, ...others].every((run) => run[x].target === run[y].target);
  const changed = names.map(() => new Set()); // For each request those it changed places with
  names.forEach((_, x) => {
    for (let y = x + 1; y < names.length; y++) {
      if (last[x].n < last[y].n || others.some((run) => run[x].n > run[y].n) || !isOneThread(x, y)) continue;
      changed[x].add(y);
      changed[y].add(x);
    }
  });
  const moved = [];
  for (;;) {
    const most = Math.max(0, ...changed.map(({ size }) => size));
    if (!most) return moved;
    const x = changed.findIndex(({ size }) => size === most);
    const [y] = changed[x];
    const isBefore = (run) => run.get(names[x]).n < run.get(names[y]).n;
    moved.push({ at: names[x], places: all.map((run) => `${isBefore(run) ? 'before' : 'after'} ${names[y]}`) });
    for (const other of changed[x]) changed[other].delete(x);
    changed[x].clear();
  }
}
