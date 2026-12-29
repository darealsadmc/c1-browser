// Where an address of a program was counted from. `C[p + 1]` counts from `p`, and so does `C[p * 4 + 1]` or
// `text.slice(10 + p * 2)`, only that one step of `p` is several places there.
const isNumber = (v) => typeof v === 'number';
const isConst = ({ op, v }) => op === 'const' && isNumber(v);

// The one part of a sum or product that is no constant, and the constant.
const apart = ({ args: [a, b] }) => {
  if (b && isConst(b)) return [a, b.v];
  return b && isConst(a) ? [b, a.v] : [];
};
// `(p << 1) + p` is `p * 3`: [p, 3]. Only one step deep, since a sum in a hash can hold itself many times.
const timesIn = (node) => {
  const [inner, n] = node.args.length === 2 && inProduct(node) ? apart(node) : [];
  if (node.op === '*' && inner && isFactor(n)) return [inner, n];
  return inner && inner === node.args[0] && n >= 0 && n <= 16 ? [inner, 2 ** n] : [node, 1];
};
const inProduct = ({ op }) => op === '*' || op === '<<';
const twiceIn = ({ op, args }) => {
  if (op !== '+' || args.length !== 2 || !args.some(inProduct)) return [];
  const [[a, n], [b, m]] = args.map(timesIn);
  return a === b && isNumber(a.v) ? [a, n + m] : [];
};
const isFactor = (n) => Number.isInteger(n) && n > 0 && n <= 1 << 16;

/**
 * { node, by }: the value of `node` is `by` times that of the one it was counted from, and a constant. Also when it was
 * written to memory and read again on the way, unless `isHere` asks for places only.
 */
export function countedFrom(whole, { isHere = false } = {}) {
  let node = whole;
  let by = 1;
  const holes = []; // Constants that were put into the lowest bits: { node, by, bits }
  for (;;) {
    const [inner, n] = node.args.length === 2 ? apart(node) : [];
    const [same, times] = inner ? [] : twiceIn(node);
    if (inner && (node.op === '+' || (node.op === '-' && inner === node.args[0]))) node = inner;
    else if (same) [node, by] = [same, by * times];
    else if (inner && node.op === '*' && isFactor(n)) [node, by] = [inner, by * n];
    else if (inner === node.args[0] && node.op === '<<' && n >= 0 && n <= 16) [node, by] = [inner, by * 2 ** n];
    else if (inner && node.op === '|' && n >= 0) {
      holes.push({ node, by, bits: n ? 32 - Math.clz32(n) : 0 });
      node = inner;
    } else if (node.op === 'number' && isNumber(node.args[0].v)) [node] = node.args;
    else if (!isHere && node.op === 'cell' && node.from) node = node.from;
    else break;
  }
  // `p << 2 | 1` is a sum only because the lowest bits of `p << 2` are free.
  const full = holes.find((h) => (by / h.by) % 2 ** h.bits);
  return full ? { node: full.node, by: full.by } : { node, by };
}

/**
 * The same for a formula: { f, by, more } if it is `f * by + more`. `f` is what is left when all constants are gone.
 */
export function timesOf(whole) {
  let [f, by, more] = [whole, 1, 0];
  for (;;) {
    const [op, a, b] = f;
    if (op === 'number') {
      f = a; // An address is a number already
      continue;
    }
    const isNum = (x) => Array.isArray(x) && x[0] === 'num' && isNumber(x[1]);
    const [inner, n] = isNum(b) ? [a, b[1]] : isNum(a) && Array.isArray(b) ? [b, a[1]] : [];
    if (!inner || inner[0] === 'num') return { f, by, more };
    if (op === '+') [f, more] = [inner, more + by * n];
    else if (op === '-' && inner === a) [f, more] = [inner, more - by * n];
    else if (op === '*' && isFactor(n)) [f, by] = [inner, by * n];
    else if (op === '<<' && inner === a && n >= 0 && n <= 16) [f, by] = [inner, by * 2 ** n];
    else return { f, by, more };
  }
}
/** How far behind its instruction an address is that this formula keeps, or null if it is none. */
export const keptAddress = (f) => (f[0] === '/' && f[1][0] === 'pc' ? f[1][1] : f[0] === 'pc' ? f[1] : null);
