// Questions that have the same answer whatever they ask about: `(x * x + x) % 2 === 0`. Junk code is full of them, so
// that a program seems to have ways that it never goes. Here such an answer is proven, by trying every value there is.
import { change, evaluate, same, text, walk } from './formula.js';

const MOST = 65_535; // The largest value that is tried
const FROM_OUTSIDE = new Set(['var', 'cell', 'char', 'result', 'given', 'object', 'fresh', 'threw', 'invoke', 'new']);
const isMask = (f) => f?.[0] === 'num' && Number.isInteger(f[1]) && f[1] >= 0 && f[1] <= MOST;
// `mask` of `a & mask`: a whole number from 0 up to it, whatever `a` is.
const maskOf = ([op, a, b]) => (op !== '&' ? null : isMask(b) ? b[1] : isMask(a) ? a[1] : null);

const ANY = ['var', 'any value'];
const known = new Map(); // Text of a question about ANY, and its largest value -> the answer, or null

function tryAll(f, most) {
  let answer = null;
  for (let x = 0; x <= most; x++) {
    if ((x & most) !== x) continue;
    const v = evaluate(f, { variable: () => x });
    if (typeof v !== 'boolean' || (answer !== null && v !== answer)) return null;
    answer = v;
  }
  return answer;
}

/** true or false if a question has this answer for every value, null if that is not known. */
export function alwaysSays(f) {
  for (const part of walk(f)) {
    const most = maskOf(part);
    if (most === null) continue;
    const about = change(f, (g) => (same(g, part) ? ANY : g));
    if ([...walk(about)].some((g) => FROM_OUTSIDE.has(g[0]) && g !== ANY)) continue;
    const key = `${most} ${text(about)}`;
    if (!known.has(key)) known.set(key, tryAll(about, most));
    return known.get(key);
  }
  return null;
}
