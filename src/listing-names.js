// Names for objects that stand only in the listing. The program as code leaves out what the interpreter does for
// itself, such as counting its steps in `r[10] = (r[10] + 1) % code.length`, so nothing there has a name for them.
import { evaluate, walk } from './formula.js';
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
