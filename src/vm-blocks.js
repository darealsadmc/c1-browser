// The program of a VM as blocks for a drawn graph: instructions that only follow each other stand in one block, and an
// edge is a way from the last instruction of one to the first of another.

/**
 * rows: those of listingRows(), with `next: [{ to, when, ran, call }]`.
 * followed: [{ from, to, n }], how often a step at one address was followed by one at the other.
 * Gives { entry, blocks, edges }:
 *   blocks  [{ key, rows, count }], `rows` as positions, `count` how often the first of them ran. Without rows it is an
 *           address that nobody has read, because nothing went there
 *   edges   [{ from, to, when, ran, n }], one for all ways between two blocks. `n` is missing where the code at an
 *           address has several versions, because the steps name only the address
 */
export function blocksOf(rows, entry, followed = []) {
  const often = new Map(followed.map(({ from, to, n }) => [`${from} ${to}`, n]));
  const taken = (from, to) => often.get(`${from} ${to}`) ?? 0;
  const at = new Map(rows.map((r, k) => [r.id, k]));
  const versions = new Map();
  for (const { pc } of rows) versions.set(pc, (versions.get(pc) ?? 0) + 1);
  const out = rows.map((row) => joinedWays(row));
  for (const way of unsaid(rows, followed)) out[way.at].push(way);
  const into = new Map(); // Id -> how many instructions go there
  for (const ways of out) for (const { to } of ways) into.set(to, (into.get(to) ?? 0) + 1);

  // An instruction goes on in its block if there is one way to the next, and nothing else goes there.
  const follows = (k) => {
    const [way, more] = out[k];
    const next = way && !more ? at.get(way.to) : undefined;
    if (next === undefined || next === k || into.get(way.to) > 1 || way.to === entry) return -1;
    return !!rows[k].count === !!rows[next].count ? next : -1;
  };
  const isInside = new Set(rows.map((_, k) => follows(k)));
  const blocks = [];
  const done = new Set();
  const add = (first) => {
    const list = [];
    for (let k = first; k >= 0 && !done.has(k); k = follows(k)) {
      done.add(k);
      list.push(k);
    }
    if (list.length) blocks.push({ key: rows[first].id, rows: list, count: rows[first].count });
  };
  rows.forEach((_, k) => !isInside.has(k) && add(k));
  rows.forEach((_, k) => add(k)); // A circle that nothing else goes into

  const edges = blocks.flatMap(({ key, rows: list }) => {
    const last = list.at(-1);
    return out[last].map(({ to, when, ran, call }) => {
      const isOne = versions.get(rows[last].pc) === 1 && (versions.get(rows[at.get(to)]?.pc) ?? 1) === 1;
      // The step after a call is the first one of the function.
      const n = call !== undefined ? rows[last].count : taken(rows[last].pc, rows[at.get(to)]?.pc ?? Number(to));
      return { from: key, to, when, ran, ...((isOne || !ran) && { n: ran ? n : 0 }) };
    });
  });
  const known = new Set(blocks.map((b) => b.key));
  for (const { to } of edges) {
    if (known.has(to)) continue;
    known.add(to);
    blocks.push({ key: to, rows: [], count: 0 });
  }
  return { entry: known.has(entry) ? entry : blocks[0]?.key, blocks, edges };
}

// Where the steps went and no way of the instruction says so, because it is not explained. The way into a function and
// back from it is no way of the program: the instruction that calls goes on behind it.
function unsaid(rows, followed) {
  const at = new Map(rows.map((r, k) => [r.pc, k]));
  const calls = rows.flatMap((r) => r.next.filter((w) => w.call !== undefined));
  const behind = new Set(calls.map((w) => Number.parseInt(w.to, 10)));
  const versions = Map.groupBy(rows, (r) => r.pc);
  const isSaid = ({ from, to }) =>
    versions.get(from).some((r) => r.next.some((w) => w.call !== undefined || Number.parseInt(w.to, 10) === to));
  return followed
    .filter((f) => at.has(f.from) && at.has(f.to) && !isSaid(f))
    .filter((f) => !(behind.has(f.to) && !rows[at.get(f.from)].next.length))
    .map((f) => ({ at: at.get(f.from), to: rows[at.get(f.to)].id, when: '', ran: true }));
}

function joinedWays({ next = [] }) {
  const ways = Map.groupBy(next, (w) => w.to);
  return [...ways].map(([to, all]) => ({
    to,
    when: all.every((w) => w.when) ? all.map((w) => w.when).join(' || ') : '',
    ran: all.some((w) => w.ran),
    call: all.find((w) => w.call !== undefined)?.call,
  }));
}
