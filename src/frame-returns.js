// The part of a return that belongs to the caller, see src/call-frames.js.
import { endsOf } from './flow.js';
import { change, walk } from './formula.js';
import { isHelper } from './frame-values.js';

const str = JSON.stringify;

// The instruction that ends a function puts the result where the caller wants it, and goes back to the frame of the
// caller. That is what the caller does: only there it is known which place this is. So these statements stand behind
// each call from now on. Where several returns only differ in which value they give, the function gives this value.
export function takeReturnsOut(bodies, helper) {
  const out = new Map();
  const tails = new Map();
  for (const [id, blocks] of bodies) {
    // Two functions can have the same end.
    const own = blocks.map((b) => ({ ...b, body: b.body.map((s) => ({ ...s })) }));
    out.set(id, own);
    if (id === 'main') continue;
    const ends = own.filter((b) => b.end.back);
    if (own.some((b) => b.end.test && endsOf(b.end).some((e) => e.back))) return null;
    if (!ends.length) {
      tails.set(id, null); // It never came back
      continue;
    }
    if (ends.some((b) => b.body.some((s) => s.kept || s.flag || s.fn !== undefined || s.wild))) return null;
    const [first] = ends;
    const tail = commonTail(ends, id);
    if (!tail) return null;
    ends.forEach(
      (b, n) =>
        (b.body = tail.values.map(({ to, all }) => ({ ...first.body[0], to, f: all[n], pc: b.pc, pcs: [b.pc] }))),
    );
    tails.set(id, tail.statements);
  }
  for (const [id, blocks] of out) {
    for (const b of blocks) {
      b.body = b.body.flatMap((s) => {
        if (s.fn === undefined) return [s];
        const tail = tails.get(s.fn);
        if (!tail) return [s];
        // Helpers of the return are helpers of this place from now on.
        const own = new Map();
        const mine = (f) => change(f, (g) => own.get(str(g)) ?? g);
        const after = tail.map((t) => {
          const f = mine(t.f);
          if (isHelper(t.to)) own.set(str(t.to), helper());
          return { ...t, f, to: mine(t.to), pc: s.pc, pcs: [...(s.pcs ?? [])] };
        });
        return [s, ...after];
      });
    }
    if (id !== 'main' && blocks.some((b) => endsOf(b.end).some((e) => e.returns))) out.get(id).leaves = true;
  }
  return out;
}
// { statements, values: [{ to, all }] }: the statements of all ends, where `all` has what each of them has instead of
// the variable `to`. It has a name of its own, since those of helpers never leave their block. Null if they do
// different things.
function commonTail(ends, id) {
  const [first, ...others] = ends.map((b) => b.body);
  if (others.some((o) => o.length !== first.length)) return null;
  const own = [first, ...others].map(() => new Map()); // A helper of another end -> that of the first
  const values = [];
  const join = (all) => {
    const [f] = all;
    if (all.every((g) => str(g) === str(f))) return f;
    const isAlike = all.every(
      (g) =>
        g[0] === f[0] &&
        g.length === f.length &&
        !['num', 'var', 'object'].includes(g[0]) &&
        g.every((a, n) => (Array.isArray(a) ? Array.isArray(f[n]) : Object.is(a, f[n]))), // Names in it: Math or JSON
    );
    // `regs[base + 3]` and `regs[base + 5]` are two values, and not one place with two numbers.
    if (isAlike && f[0] !== 'cell')
      return [f[0], ...f.slice(1).map((a, n) => (Array.isArray(a) ? join(all.map((g) => g[n + 1])) : a))];
    const known = values.find((v) => v.all.every((g, n) => str(g) === str(all[n])));
    if (known) return known.to;
    values.push({ to: ['var', `given ${id} ${values.length}`], all });
    return values.at(-1).to;
  };
  const written = [];
  const statements = first.map((s, n) => {
    const all = [first, ...others].map((o, k) => {
      const as = (f) => change(f, (g) => own[k].get(str(g)) ?? g);
      return { to: o[n].to, f: as(o[n].f), target: o[n].to[0] === 'cell' ? as(o[n].to) : o[n].to };
    });
    const f = join(all.map((s) => s.f));
    if (all.every((s) => isHelper(s.to))) all.forEach(({ to }, k) => k && own[k].set(str(to), all[0].to));
    else if (all.some(({ target }) => str(target) !== str(all[0].target))) return null;
    const before = values.length;
    written.push({ n, before });
    return { ...s, f };
  });
  if (statements.includes(null)) return null;
  // A value that is worked out in the function is worked out before the first statement of the return.
  const changed = first.map((s) => str(s.to));
  const isLate = ({ all }) => all.some((f) => [...walk(f)].some((g) => changed.includes(str(g))));
  return values.some(isLate) ? null : { statements, values };
}
