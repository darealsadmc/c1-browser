// What a name in a script stands for, and every place where it stands, so that a view can show another name there.
// Only what the text says: a name that is reached through `eval`, `with` or a property is not among them.
import { isFunction, parse, scopesOf } from './scopes.js';

// The function that a variable is a name of, if nothing else is ever written to it.
function functionOf({ at, init, writes }) {
  if (writes.length) return null;
  return [at, init].find(isFunction) ?? null;
}
const thingOf = (variable) => {
  const code = variable.kind === 'param' || variable.kind === 'catch' ? null : functionOf(variable);
  if (code) return { kind: 'function', start: code.start, end: code.end };
  const [{ start, end }] = variable.declared;
  return { kind: 'variable', start, end };
};
const keyOf = ({ kind, start, end }) => `${kind} ${start} ${end}`;

export class Bindings {
  #scopes;
  #things; // key -> its variables
  constructor(text) {
    this.#scopes = scopesOf(parse(text));
    this.#things = Map.groupBy(this.#scopes.variables, (v) => keyOf(thingOf(v)));
  }

  /** What the name at this character stands for: { kind, start, end, name, uses }, or undefined. */
  at(offset) {
    for (const [id, variable] of this.#scopes.of) {
      if (!variable || offset < id.start || offset >= id.end) continue;
      const thing = thingOf(variable);
      return { ...thing, name: variable.name, uses: this.placesOf(thing).length };
    }
    return undefined;
  }

  /** Where a function or variable is named: [{ at, end, isShort }]. `isShort`: `{ a }`, which means `{ a: a }`. */
  placesOf(thing) {
    const { parents } = this.#scopes;
    const isShort = (id) => {
      const above = parents.get(id);
      const property = above?.type === 'AssignmentPattern' && above.left === id ? parents.get(above) : above;
      return property?.type === 'Property' && !!property.shorthand;
    };
    const ids = (this.#things.get(keyOf(thing)) ?? []).flatMap((v) => [...v.declared, ...v.refs]);
    return [...new Set(ids)]
      .sort((a, b) => a.start - b.start)
      .map((id) => ({ at: id.start, end: id.end, ...(isShort(id) && { isShort: true }) }));
  }
}
