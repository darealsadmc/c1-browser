// What a built-in function did to a list. The trace shows such a call and not what it wrote. That follows from what was
// in the list and what the function was given, or nobody knows it until the list is read again.
import { CALC, DELETES, OTHER, Ref } from './shadow.js';
import { LOST, MOST_GONE } from './vm-states.js';

const METHODS = new Set(['copyWithin', 'fill', 'reverse', 'set', 'shift', 'sort', 'splice', 'unshift']);
const MOST = 2_000_000; // Entries that are worked out for one VM. A program can take each number with shift()

const isList = (v) => v instanceof Ref && /^(Array|typed)$/.test(v.what);
const isKnown = (v) => v !== LOST && v !== OTHER;
const isPlain = (v) => isKnown(v) && !(v instanceof Ref) && typeof v !== 'symbol';
// As a function of the language reads an index: from the end if it is below 0.
function indexOf(v, length, otherwise) {
  if (v === undefined) return otherwise;
  const n = Math.trunc(Number(v)) || 0;
  return n < 0 ? Math.max(length + n, 0) : Math.min(n, length);
}

export class ListChanges {
  #shadow;
  #now = new Map(); // Object that was changed so -> { cells: key -> value, isLost: whether nothing else is known }
  // Typed array -> how long it was made, with 0 in every place. Not if others can write to its memory.
  #sizes = new Map();
  #left = MOST;
  constructor(shadow) {
    this.#shadow = shadow;
  }
  /** A read or a write that the trace shows. */
  saw({ v: object }, { v: key }, v) {
    if (key === 'buffer') this.#sizes.delete(object?.id);
    this.#now.get(object?.id)?.cells.set(String(key), v);
  }
  /** A list that got shorter, seen in the trace: what lay between the two lengths is gone. */
  shortened({ id }, now, was) {
    const cells = this.#now.get(id)?.cells;
    if (!cells) return;
    if (was - now > MOST_GONE) this.#now.set(id, { cells: new Map(), isLost: true });
    else for (let n = now; n < was; n++) cells.set(String(n), undefined);
  }
  #at(id, key) {
    const now = this.#now.get(id);
    if (now?.cells.has(String(key))) return now.cells.get(String(key));
    const held = now?.isLost ? null : this.#shadow.heldAt(id, String(key));
    if (held) return held.v;
    return !now?.isLost && Number(key) < this.#sizes.get(id) ? 0 : LOST;
  }
  /**
   * What a call changed: null if it is not one of these functions, or { id, name, before, after }, lists of
   * [key, value]. A value is LOST if it is not known. Without `after` nothing is known of the whole object any more.
   */
  of({ name, callee, args, v }) {
    if (name === 'subarray') this.#sizes.delete(args[0]?.v?.id);
    if (
      name === 'new' &&
      v instanceof Ref &&
      v.what === 'typed' &&
      Number.isInteger(args[0]?.v) &&
      !/^big/.test(v.about)
    )
      this.#sizes.set(v.id, args[0].v);
    if (name === DELETES) return this.#changed(args[0].v, 'delete', [[args[1].v, undefined]]);
    const call = this.#calledBy(name, callee, args);
    if (!call) return null;
    const { method, list, given } = call;
    const after = v === OTHER || !given ? null : this.#after(method, list, given, v); // OTHER: it threw an error
    return after ? this.#changed(list, method, after) : this.#lost(list, method);
  }
  // Which method changes which object, also through call() and apply(). `given` is null if that is not known.
  #calledBy(name, callee, args) {
    const values = args.map((node) => node?.v);
    const isNative = (f) => f instanceof Ref && f.what === 'native';
    if (!isNative(callee?.v)) return null;
    const isMethod = (f) => isNative(f) && METHODS.has(f.about);
    const [list, ...given] = values;
    const isSpread = args.at(-1)?.op === 'spread'; // Nobody knows how many arguments these are
    if (METHODS.has(name) && !this.#isFor(name, list)) return null;
    if (METHODS.has(name)) return { method: name, list, given: isSpread ? null : given };
    if (name === 'call' && isMethod(values[0])) return this.#borrowed(values[0], values[1], values.slice(2));
    if (name === 'apply') {
      const [f, on, all] = isMethod(list) ? values : given; // Reflect.apply() gets the function as well
      return isMethod(f) ? this.#borrowed(f, on, all === undefined ? [] : this.#entriesOf(all)) : null;
    }
    const [target, key] = given;
    if (!(target instanceof Ref)) return null;
    if (/^(assign|defineProperties|getRandomValues)$/.test(name)) return { method: name, list: target, given: null };
    if (name === 'defineProperty') return { method: name, list: target, given: [key, LOST] };
    return null;
  }
  #isFor(method, list) {
    return isList(list) && (method !== 'set' || list.what === 'typed');
  }
  #borrowed({ about: method }, list, given) {
    return this.#isFor(method, list) ? { method, list, given } : null;
  }
  // All values of a list, or null if one is not known.
  #entriesOf(list) {
    const length = isList(list) ? this.#lengthOf(list) : undefined;
    if (length === undefined || (this.#left -= length) < 0) return null;
    const all = Array.from({ length }, (_, n) => this.#at(list.id, n));
    return all.every(isKnown) ? all : null;
  }
  #lengthOf(list) {
    const length = this.#shadow.lengthOf(list) ?? this.#sizes.get(list.id) ?? this.#at(list.id, 'length');
    return Number.isInteger(length) ? length : undefined;
  }

  // ---- What each function does: [[key, value]] for the entries that it wrote, or null
  #after(method, list, given, v) {
    if (method === 'defineProperty') return isPlain(given[0]) ? [given] : null;
    const now = this.#lengthOf(list);
    const at = (n) => this.#at(list.id, n);
    if (method === 'copyWithin' || method === 'fill') return this.#range(method, list, given, now, at);
    if (method === 'set') return this.#set(list, given);
    if (now === undefined) return null;
    if (method === 'reverse') return this.#many(0, now, (n) => at(now - 1 - n))?.filter(([n]) => n !== now - 1 - n);
    if (method === 'sort') return given[0] === undefined ? this.#sorted(list, now, at) : null;
    // `now` is how long it is after the call.
    if (method === 'shift') return this.#many(0, now, (n) => at(n + 1))?.concat([[now, undefined]]);
    if (method === 'unshift') return this.#many(0, now, (n) => (n < given.length ? given[n] : at(n - given.length)));
    const taken = v instanceof Ref ? this.#shadow.lengthOf(v) : undefined;
    if (taken === undefined || (given.length > 0 && !isPlain(given[0]))) return null;
    const put = given.slice(2);
    const from = given.length ? indexOf(given[0], now + taken - put.length, 0) : now;
    if (taken === put.length) return put.map((value, n) => [from + n, value]);
    const rest = this.#many(from, now, (n) => (n - from < put.length ? put[n - from] : at(n + taken - put.length)));
    return rest && rest.concat(this.#many(now, now + taken - put.length, () => undefined) ?? []);
  }
  #many(from, to, value) {
    if (to > from && (this.#left -= to - from) < 0) return null;
    return Array.from({ length: Math.max(to - from, 0) }, (_, n) => [from + n, value(from + n)]);
  }
  #range(method, list, given, known, at) {
    const [value, ...range] = method === 'fill' ? given : [undefined, ...given];
    if (!range.every(isPlain)) return null;
    // How long a typed array is can be unknown. It is no matter if the last entry that this touches was seen.
    const isInside = range.length > 1 && range.every((n) => Number.isInteger(n) && n >= 0);
    const length = known ?? (isInside && at(Math.max(...range) - 1) !== LOST ? Infinity : undefined);
    if (length === undefined) return null;
    if (method === 'fill') {
      const v = this.#fitting(list, value);
      return this.#many(indexOf(range[0], length, 0), indexOf(range[1], length, length), () => v);
    }
    const [to, from] = [indexOf(range[0], length, 0), indexOf(range[1], length, 0)];
    const count = Math.min(indexOf(range[2], length, length) - from, length - to);
    if (known === undefined && (range.length < 3 || at(to + count - 1) === LOST)) return null;
    return this.#many(to, to + count, (n) => at(n - to + from));
  }
  #set(list, [from, offset]) {
    const all = this.#entriesOf(from);
    if (!all || (offset !== undefined && !Number.isInteger(offset))) return null;
    return all.map((v, n) => [n + (offset ?? 0), this.#fitting(list, v)]);
  }
  #sorted(list, length, at) {
    const all = this.#many(0, length, at)?.map(([, v]) => v);
    if (!all?.every(isPlain)) return null;
    const isTyped = list.what === 'typed';
    if (isTyped && !all.every((v) => typeof v === 'number')) return null;
    const sorted = isTyped ? [...Float64Array.from(all).sort()] : all.sort();
    return sorted.map((v, n) => [n, v]);
  }
  // A typed array makes another number of what it is given.
  #fitting({ what, about }, v) {
    if (what !== 'typed') return v;
    return isPlain(v) && typeof v !== 'bigint' && about in CALC ? CALC[about](v) : LOST;
  }

  // ---- What is known from now on
  #of(id) {
    if (!this.#now.has(id)) this.#now.set(id, { cells: new Map(), isLost: false });
    return this.#now.get(id);
  }
  #changed({ id }, name, after) {
    const before = after.map(([key]) => [key, this.#at(id, key)]);
    const { cells } = this.#of(id);
    for (const [key, v] of after) cells.set(String(key), v);
    return { id, name, before, after };
  }
  #lost(list, name) {
    const before = this.#many(0, this.#lengthOf(list) ?? 0, (n) => this.#at(list.id, n)) ?? [];
    this.#now.set(list.id, { cells: new Map(), isLost: true });
    return { id: list.id, name, before, after: null };
  }
}
