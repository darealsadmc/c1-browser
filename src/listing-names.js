// Names for objects that stand only in the listing. The program as code leaves out what the interpreter does for
// itself, such as counting its steps in `r[10] = (r[10] + 1) % code.length`, so nothing there has a name for them.
import { change, evaluate, walk } from './formula.js';
import { Ref } from './shadow.js';

const str = JSON.stringify;
const isSame = (a, b) => a === b || (a instanceof Ref && b instanceof Ref && a.id === b.id);

/**
 * `names` of the decompiled program with more: the program itself is `code`, and an object is called like the variable
 * or the property that held it when the program began. `initial`: what was there then, `program`: where the program is.
 * What nothing held stays nameless.
 */
export function withObjects(names, formulas, { initial, program }) {
  const at = initial.at({ program });
  const out = new Map(names);
  const taken = new Set([...names.values()].map((n) => n.name));
  const add = (f, wish, kind) => {
    let name = wish;
    for (let n = 2; taken.has(name); n++) name = `${wish}${n}`;
    taken.add(name);
    out.set(str(f), { name, kind, f });
  };
  for (const f of formulas.flatMap((g) => [...walk(g)])) {
    if (f[0] !== 'object' || out.has(str(f))) continue;
    const v = evaluate(f, at);
    if (!(v instanceof Ref)) continue;
    if (isSame(v, program)) add(f, 'code', 'list');
    else {
      const [holder] = [...initial.variables].find(([, held]) => isSame(held, v)) ?? [];
      const wish = holder === undefined ? propertyOf(v, initial.cells) : nameOf(holder, names);
      if (wish !== undefined) add(f, wish, 'variable');
    }
  }
  return out;
}
// `35.constants` is the place of a property. The numbered ones are entries of a list, which say nothing.
function propertyOf(v, cells) {
  for (const [place, held] of cells) {
    const key = isSame(held, v) && /^[^.]+\.([A-Za-z_$][\w$]*)$/.exec(place)?.[1];
    if (key) return key;
  }
  return undefined;
}
// `f7.<this>`: the object that the function was called on.
const nameOf = (variable, names) =>
  names.get(str(['var', variable]))?.name ?? (variable.endsWith('<this>') ? 'this' : variable);

/**
 * How a line says what the calls of an instruction gave. What only one place uses stands there, and a new list with all
 * that is put into it is `[7, [8]]`. The others have a name, `result0`. `calls`: formulas, `effects`: [{ to, f }],
 * `asked`: formulas of conditions, where nothing can be put in, `end`: the others.
 * Gives { calls: [text], effects, inside }, without what stands somewhere else. `inside` changes another formula.
 */
export function resultsInPlace({ calls, effects, asked, end }, show) {
  const fills = calls.map((_, n) => effects.filter(({ to: [op, holder] }) => op === 'cell' && isResult(holder, n)));
  const uses = calls.map(() => 0);
  const count = (f, by) => [...walk(f)].forEach((g) => isResult(g) && g[1] in uses && (uses[g[1]] += by));
  for (const { to, f } of effects) {
    count(f, 1);
    to.slice(1).forEach((g) => Array.isArray(g) && !isResult(g) && count(g, 1));
  }
  [...calls, ...end].forEach((f) => count(f, 1));
  asked.forEach((f) => count(f, 2)); // With its name
  const literals = calls.map((f, n) => (f[0] === 'fresh' ? f[1] === 'array' && entriesOf(fills[n]) : f));
  const partsOf = (n) => (literals[n] ? [...walk(literals[n])].filter((g) => isResult(g)).map(([, k]) => k) : []);
  const isPlaced = calls.map((_, n) => {
    if (uses[n] !== 1 || !literals[n] || (calls[n][0] !== 'fresh' && fills[n].length)) return false;
    const inIt = new Set(partsOf(n));
    for (const k of inIt) partsOf(k).forEach((part) => inIt.add(part));
    return !inIt.has(n); // A list that lies in itself
  });
  const inside = (f) => change(f, (g) => (isResult(g) && isPlaced[g[1]] ? inside(literals[g[1]]) : g));
  const isGone = (e) => isPlaced.some((is, n) => is && fills[n].includes(e));
  const textOf = (f, n) => `${uses[n] || fills[n].length ? `result${n} = ` : ''}${show(inside(f))}`;
  return {
    calls: calls.map(textOf).filter((_, n) => !isPlaced[n]),
    effects: effects.filter((e) => !isGone(e)).map((e) => ({ ...e, to: insideOf(e.to, inside), f: inside(e.f) })),
    inside,
  };
}
const isResult = ([op, n], wanted = n) => op === 'result' && n === wanted;
const insideOf = ([op, ...at], inside) => [op, ...at.map((g) => (Array.isArray(g) ? inside(g) : g))];
// `[7, 8]` for a list that gets its entries one after the other, or null.
function entriesOf(fills) {
  const isAt = ({ to }, key) => to[2][0] === 'num' && to[2][1] === key;
  const entries = fills.filter((e) => !isAt(e, 'length'));
  const isLast = fills.slice(0, entries.length).every((e) => !isAt(e, 'length'));
  const isWhole = fills.slice(entries.length).every((e) => e.f[0] === 'num' && e.f[1] === entries.length);
  if (!isLast || !isWhole || fills.length > entries.length + 1 || !entries.every(isAt)) return null;
  return entries.length ? ['list', ...entries.map((e) => e.f)] : ['fresh', 'array'];
}
