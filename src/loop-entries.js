// A loop that is entered at several blocks cannot be written with while and break. One of these blocks becomes its
// head. What the other entries reach of the loop before they come to the head is there twice: once inside of the loop,
// and once on the way into it. A block is { id, body: [text], end }, as in src/structure.js.
const MOST_BLOCKS = 2000;
const FREE = 20_000; // Letters that never count as too many
const MOST_GROWN = 3;

const targets = (end) => {
  if (end.test) return [...targets(end.yes), ...targets(end.no)];
  return end.go === undefined ? [] : [end.go];
};
const moved = (end, to) => {
  if (end.test) return { ...end, yes: moved(end.yes, to), no: moved(end.no, to) };
  return end.go === undefined ? end : { ...end, go: to(end.go) };
};
const testsOf = (end) => (end.test ? JSON.stringify(end.test).length + testsOf(end.yes) + testsOf(end.no) : 0);
const sizeOf = ({ body, end }) => body.reduce((sum, text) => sum + text.length, 0) + testsOf(end) + 1;

/** The same blocks with one entry for each loop, or null when that takes too many copies. */
export function withSingleEntries(list, entry) {
  const all = new Map(list.map((b) => [b.id, b]));
  const isStart = (id) => id === entry;
  let size = list.reduce((sum, b) => sum + sizeOf(b), 0);
  const most = FREE + MOST_GROWN * size;
  let copies = 0;
  // Loops that still have to be looked at, each as the set of blocks it can be in.
  const regions = [new Set(all.keys())];
  while (regions.length) {
    const region = regions.pop();
    for (const loop of loopsIn(all, region)) {
      const entries = entriesOf(all, loop, isStart);
      const reached = new Map(entries.map((id) => [id, reachedWithout(all, loop, id, entries)]));
      const costOf = (id) => [...reached.get(id)].reduce((sum, x) => sum + sizeOf(all.get(x)), 0);
      const cheapest = entries.reduce((best, id) => (costOf(id) < costOf(best) ? id : best));
      // The start of everything has no block before it that could go to a copy.
      const head = entries.find(isStart) ?? cheapest;
      if (entries.length > 1) {
        const twice = reached.get(head);
        size += costOf(head);
        if (size > most || all.size + twice.size > MOST_BLOCKS) return null;
        const copyOf = new Map([...twice].map((id) => [id, `${id} copy ${++copies}`]));
        const toCopy = (id) => copyOf.get(id) ?? id;
        for (const [id, b] of [...all]) if (!loop.has(id)) all.set(id, { ...b, end: moved(b.end, toCopy) });
        for (const [id, copy] of copyOf) {
          const b = all.get(id);
          all.set(copy, { id: copy, body: [...b.body], end: moved(b.end, toCopy) });
        }
        regions.push(new Set(copyOf.values()));
      }
      loop.delete(head);
      regions.push(loop); // Loops inside of it
    }
  }
  return [...all.values()];
}

// Where a loop is entered from outside.
function entriesOf(all, loop, isStart) {
  const found = new Set([...loop].filter(isStart));
  for (const [id, { end }] of all) if (!loop.has(id)) for (const t of targets(end)) if (loop.has(t)) found.add(t);
  return [...found];
}

// What the other entries of the loop reach in it without going through its head.
function reachedWithout(all, loop, head, entries) {
  const seen = new Set();
  const queue = entries.filter((id) => id !== head);
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...targets(all.get(id).end).filter((t) => t !== head && loop.has(t)));
  }
  return seen;
}

// The largest sets of blocks of a region in which each reaches each other (Tarjan), without single blocks that do not
// go to themselves.
function loopsIn(all, region) {
  const number = new Map();
  const low = new Map();
  const open = [];
  const isOpen = new Set();
  const loops = [];
  const next = (id) => targets(all.get(id).end).filter((t) => region.has(t));
  const enter = (id) => {
    number.set(id, number.size);
    low.set(id, number.get(id));
    open.push(id);
    isOpen.add(id);
    return { id, to: next(id), at: 0 };
  };
  for (const start of region) {
    if (number.has(start)) continue;
    const path = [enter(start)];
    while (path.length) {
      const here = path.at(-1);
      const lower = (n) => low.set(here.id, Math.min(low.get(here.id), n));
      if (here.at < here.to.length) {
        const t = here.to[here.at++];
        if (!number.has(t)) path.push(enter(t));
        else if (isOpen.has(t)) lower(number.get(t));
        continue;
      }
      path.pop();
      if (path.length) low.set(path.at(-1).id, Math.min(low.get(path.at(-1).id), low.get(here.id)));
      if (low.get(here.id) !== number.get(here.id)) continue;
      const loop = new Set(open.splice(open.indexOf(here.id)));
      for (const id of loop) isOpen.delete(id);
      if (loop.size > 1 || next(here.id).includes(here.id)) loops.push(loop);
    }
  }
  return loops;
}
