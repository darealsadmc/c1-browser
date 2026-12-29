// Interpreters that read their operands ahead keep them in variables: `v = 8` stands in one block, and
// `v3 = code[v + 1]` in the next. Where every way into a block brings the same number, the variable is that number
// there, and what is read from the program at a known place is known too. Then nothing of reading the program is left.
import { endsOf, fold } from './flow.js';
import { evaluate, num, UNKNOWN } from './formula.js';

const str = JSON.stringify;
const NAMED = new Set(['var', 'object', 'call']); // Their first part is a name and no formula
const isAssumed = (f) => f[0] === 'num' && f[2] === 'assumed';

/**
 * Puts numbers into the blocks of one function and takes out what they decide. `first`: Map text of a variable -> the
 * number that it holds when the function begins. `places` as in src/flow.js, `about`:
 * { read(object, key), variable(name), object(name) }, what is known of the program and of texts that the interpreter
 * holds, as evaluate() wants it. Gives whether anything changed.
 */
export function carryNumbers(blocks, entry, places, about, first = new Map()) {
  const all = new Map(blocks.map((b) => [b.id, b]));
  const before = new Map([[entry, first]]); // Block -> what each variable holds when it begins
  const left = [entry];
  while (left.length) {
    const id = left.pop();
    const { end } = through(all.get(id), before.get(id), places, about);
    for (const { go, now } of end.goes) {
      if (!all.has(go)) continue;
      const known = before.get(go);
      const both = known ? new Map([...known].filter(([key, f]) => Object.is(now.get(key)?.[1], f[1]))) : now;
      if (known && both.size === known.size) continue;
      before.set(go, both);
      left.push(go);
    }
  }
  let changed = false;
  for (const [id, now] of before) {
    const b = all.get(id);
    const { body, end, isOther } = through(b, now, places, about);
    if (isOther) [b.body, b.end, changed] = [body, end.f, true];
  }
  return changed;
}
/** Those that can still be reached. */
export function reached(blocks, entry) {
  const all = new Map(blocks.map((b) => [b.id, b]));
  const seen = new Set([entry]);
  for (const id of seen) for (const { go } of endsOf(all.get(id)?.end ?? {})) if (go !== undefined) seen.add(go);
  return blocks.filter((b) => seen.has(b.id));
}

function through({ body, end }, before, places, about) {
  let now = new Map(before);
  let isOther = false;
  const known = (f) => {
    const g = worked(f, now, about).f;
    if (g !== f) isOther = true;
    return g;
  };
  const statements = body.map((s) => {
    const to = s.to[0] === 'cell' ? [s.to[0], ...s.to.slice(1).map(known)] : s.to;
    const f = known(s.f);
    // A function of the program, and an instruction that nobody explained, can change every variable.
    if (s.wild || s.fn !== undefined) now = new Map();
    if (s.flag) now.delete(str(s.flag));
    const isOwn = s.to[0] === 'var' && places.isOwn(s.to);
    if (isOwn && f[0] === 'num' && typeof f[1] === 'number' && !isAssumed(f) && !s.flag) now.set(str(s.to), f);
    else now.delete(str(s.to));
    return { ...s, to, f };
  });
  const goes = [];
  const ending = (e, held) => {
    if (e.test) {
      const { f, v } = worked(e.test, held, about);
      if (typeof v === 'boolean' || typeof v === 'number') {
        isOther = true;
        return ending(v ? e.yes : e.no, held);
      }
      if (f !== e.test) isOther = true;
      return { ...e, test: f, yes: ending(e.yes, told(f, held, places)), no: ending(e.no, held) };
    }
    if (e.go !== undefined) goes.push({ go: e.go, now: held });
    if (!e.returns || e.isLeft) return e;
    const { f } = worked(e.returns, held, about);
    if (f !== e.returns) isOther = true;
    return { ...e, returns: f };
  };
  const f = ending(end, now);
  return { body: statements, end: { f, goes }, isOther };
}
// Behind `if (v === 8)` it is 8. That does not tell 0 from -0.
function told([op, a, b], held, places) {
  const isNumber = op === '===' && a[0] === 'var' && places.isOwn(a) && b[0] === 'num' && typeof b[1] === 'number';
  return isNumber && b[1] && !isAssumed(b) ? new Map(held).set(str(a), b) : held;
}

// { f, v }: the formula with every part written as a number that is one, and its value or UNKNOWN. A part that has not
// changed stays the same object.
function worked(f, now, about) {
  if (f[0] === 'num') return { f, v: isAssumed(f) ? UNKNOWN : f[1] };
  const parts = f.slice(1).map((a) => (Array.isArray(a) ? worked(a, now, about) : null));
  const variable = (name) => now.get(str(['var', name]))?.[1] ?? about.variable(name);
  // `Number.parseInt` and `Math.imul` are the same whatever they are taken from.
  const isSelf = (n) => f[0] === 'call' && n === 1;
  const isOpen = parts.some((p, n) => (p ? p.v === UNKNOWN && !isSelf(n) : !NAMED.has(f[0])));
  const filled = [f[0], ...parts.map((p, n) => (p ? ['num', p.v === UNKNOWN ? undefined : p.v] : f[n + 1]))];
  const v = isOpen ? UNKNOWN : evaluate(filled, { ...about, variable });
  if (typeof v === 'number') return { f: num(v), v };
  const isSame = parts.every((p, n) => !p || p.f === f[n + 1]);
  return { f: isSame ? f : fold([f[0], ...parts.map((p, n) => p?.f ?? f[n + 1])]), v };
}
