// Lists that one literal of the script made, such as `const program = [1, 7, 2]` in a function that is called more
// than once. As long as nobody writes into them they hold the same, also where a recording read only one of them.
import { changerOf } from './moved-handlers.js';
import { Ref } from './shadow.js';

export class CopiedLists {
  #sites = new Map(); // Number of a list -> the literal it is a copy of

  /** A call or a literal of `f`. What a function of the language changed is no copy any more. */
  call(node, f) {
    const { name, kind, length, v } = node;
    if (name === 'fresh' && kind === 'array' && length > 0 && v instanceof Ref)
      this.#sites.set(v.id, `${f.code.number}:${f.last.offset}`);
    else if (changerOf(node, this.#sites)) for (const { v } of node.args.filter(Boolean)) this.#sites.delete(v?.id);
  }
  /** This bytecode put something into an object. A literal puts its own entries in, those that are worked out last. */
  write({ v }, key, value, bytecode) {
    const site = this.#sites.get(v?.id);
    if (!site || /^Create\w*Literal$/.test(bytecode)) return;
    const isOwn = bytecode === 'StaInArrayLiteral' && !(value.v instanceof Ref) && typeof value.v !== 'symbol';
    if (isOwn) this.#sites.set(v.id, `${site} ${key.v}=${typeof value.v} ${Object.is(value.v, -0) ? '-0' : value.v}`);
    else this.#sites.delete(v.id);
  }
  /** Which literal this is an untouched copy of, or undefined. */
  siteOf(id) {
    return this.#sites.get(id);
  }
}
