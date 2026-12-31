// Lists and objects that the code of an interpreter spells out, such as `[true, false, null][c[p++]]`. V8 copies one
// from the constants of the function each time, and a recording does not say what is in it. An entry that was read
// before anything was put there is a constant all the same: each copy begins the same.
import { num } from './formula.js';
import { Ref } from './shadow.js';

const isPlain = (v) => !(v instanceof Ref) && typeof v !== 'symbol';

export class CodeLiterals {
  #sites = new Map(); // Function and offset of the literal -> Map key -> value that was read, or null if it got away
  #ids = new Map(); // Number of a copy -> its site

  /** A list or object was made by a bytecode of `f`. */
  made(node, f) {
    if (node.name !== 'fresh' || !(node.kind === 'filled object' || node.length > 0) || !(node.v instanceof Ref))
      return;
    node.site = `${f.code.number}:${f.last.offset}`;
    if (!this.#sites.has(node.site)) this.#sites.set(node.site, new Map());
    this.#ids.set(node.v.id, node.site);
  }
  #gone(site) {
    this.#sites.set(site, null);
  }
  // What the entry `node` of `list` held. Something that was put there and is no constant itself tells nothing.
  #read(list, key, node) {
    const entries = this.#sites.get(list.site);
    if (!entries) return;
    const isConstant = !node.from || node.from.op === 'const';
    const isKnown = entries.has(key.v);
    if (!isConstant || !isPlain(node.v) || !isPlain(key.v)) this.#gone(list.site);
    else if (isKnown && !Object.is(entries.get(key.v), node.v)) this.#gone(list.site);
    else entries.set(key.v, node.v);
  }
  #look(root, seen) {
    const left = [root];
    while (left.length) {
      const node = left.pop();
      if (!node || seen.has(node)) continue;
      seen.add(node);
      // It is more than read here: kept, compared or handed on. Behind the head of a loop it is only known as what a
      // register holds, and nobody would see that something was put into it before.
      const site = node.site ?? (node.v instanceof Ref ? this.#ids.get(node.v.id) : undefined);
      if (site) this.#gone(site);
      const [list, key] = node.args ?? [];
      const isEntry = node.op === 'cell' && list?.site;
      if (isEntry) this.#read(list, key, node);
      left.push(...(isEntry ? [key] : (node.args ?? [])));
      if (node.op === 'call') left.push(node.callee, node.receiver);
    }
  }
  /** Looks through what one stretch did, in the first pass. `more`: what it went on with. */
  look({ conditions, writes, meetings, calls, aside }, more) {
    if (!this.#ids.size) return;
    const seen = new Set();
    const look = (node) => this.#look(node, seen);
    for (const [place, { node, target }] of writes) {
      // A register of the function holds it for a moment. Who reads it there is seen as well.
      if (!(node.site && /^f\d/.test(place))) look(node);
      if (target?.[0].site) look(target[1]);
      else target?.forEach(look);
    }
    for (const { node } of conditions) look(node);
    for (const { read, written } of meetings) [read, written].forEach(look);
    for (const node of calls) if (!node.site) look(node);
    for (const [, v] of aside) if (v instanceof Ref && this.#ids.has(v.id)) this.#gone(this.#ids.get(v.id));
    more.forEach(look);
  }
  /** Whether everything that is ever done with it is to read constants out of it. */
  isTable(node) {
    return Boolean(node?.site && this.#sites.get(node.site)?.size);
  }
  /** ['pick', key, value, key, value …] behind the formula of the key: the entries that somebody read. */
  pick(node, key) {
    return ['pick', key, ...[...this.#sites.get(node.site)].flat().map(num)];
  }
}
