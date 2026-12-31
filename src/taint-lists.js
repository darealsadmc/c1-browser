// Which entry of a list or Map holds what, after the functions of the language that move entries about. src/taint.js
// needs it to say where one entry came from, and not only where something in the same list did.
//
// Entries that the script was not seen writing, such as the constants of a literal, have no node here. A function that
// is not understood exactly gives false, and then nobody knows any more which entry is which.
import { Ref } from './shadow.js';

const MOST_MOVED = 1000; // Moving all entries of a long list for each shift() would take forever
const isWhole = (n) => Number.isInteger(n) && n >= 0;
const isArray = (v) => v instanceof Ref && v.what === 'Array';
const MOST_ENTRIES = 2 ** 32 - 1; // Of a list. A larger number is a name like any other

/** The name of a field as the tables here have it: `list['1']` is `list[1]`, and all that is no entry is a text. */
export function placeOf(key) {
  if (typeof key === 'symbol' || key instanceof Ref) return key;
  const n = Number(key);
  return isWhole(n) && n < MOST_ENTRIES && String(n) === String(key) ? n : String(key);
}

export class Lists {
  #fields; // Object -> key -> node, shared with src/taint.js
  #lengths = new Map();
  #iterators = new Map(); // Iterator -> { of, at }: the next entry it gives
  #maps = new Map(); // Map or WeakMap -> key -> node
  #chosen = new Map(); // List -> { by, since, nodes }, see choose()

  constructor(fields) {
    this.#fields = fields;
  }

  // --- Lengths ---

  /** How many entries a list has now, or undefined. The trace tells it when it meets the list first. */
  lengthOf(v) {
    if (!isArray(v)) return undefined;
    const length = this.#lengths.has(v.id) ? this.#lengths.get(v.id) : Number(v.about);
    return isWhole(length) ? length : undefined;
  }
  setLength(v, length) {
    if (isArray(v)) this.#lengths.set(v.id, length);
  }
  /** The script wrote `node` under `key`, as placeOf() gives it. */
  wrote(v, key, node) {
    this.#chosen.get(v.id)?.since.add(key);
    if (!isArray(v)) return;
    if (key === 'length') {
      this.#cut(v, node.v);
      return;
    }
    const length = this.lengthOf(v);
    if (isWhole(key) && length !== undefined && key >= length) this.setLength(v, key + 1);
  }

  #cut(v, length) {
    const [before, fields] = [this.lengthOf(v) ?? Infinity, this.#fields.get(v.id)];
    this.setLength(v, length);
    if (!isWhole(length) || !fields || length >= before) return;
    if (before - length < fields.size) for (let n = length; n < before; n++) fields.delete(n);
    else for (const key of fields.keys()) if (isWhole(key) && key >= length) fields.delete(key);
  }

  // --- Places that were chosen ---

  /**
   * Something was written to a place that `by` chose. It could have been any other one, so each entry tells of it.
   * `name`: only what is there can have been written, and with `isAny` also what has no number as its name.
   */
  choose(v, by, { name, isAny = false } = {}) {
    const before = this.#chosen.get(v.id);
    const { names = new Set(), since = new Set() } = before ?? {};
    const isWide = name === undefined;
    if (isWide) since.clear();
    else {
      since.delete(name);
      names.add(name);
    }
    this.#chosen.set(v.id, {
      by,
      since,
      names,
      isWhole: isWide || !!before?.isWhole,
      isAny: isAny || !!before?.isAny,
      nodes: new Map(),
    });
  }
  isChosen = (v) => this.#chosen.has(v.id);
  /** The node of an entry, together with what chose the last place, unless this one was written after that. */
  at(id, key) {
    const node = this.#fields.get(id)?.get(key);
    const chosen = node && key !== 'length' ? this.#chosen.get(id) : undefined;
    if (!chosen || chosen.since.has(key)) return node;
    if (!(chosen.isWhole && isWhole(key)) && !chosen.isAny && !chosen.names.has(key)) return node;
    // The same entry gives the same node each time, or a walk through a list that holds itself never ends.
    if (!chosen.nodes.has(node)) chosen.nodes.set(node, picked(node, chosen.by));
    return chosen.nodes.get(node);
  }
  /** Key -> node, as at() gives them. */
  all(id) {
    const fields = this.#fields.get(id);
    if (!fields || !this.#chosen.has(id)) return fields;
    return new Map([...fields.keys()].map((key) => [key, this.at(id, key)]));
  }

  // --- Iterators ---

  iterate(id, of) {
    this.#iterators.set(id, { of, at: 0 });
  }
  /** The place of the next entry, which counts as taken. */
  next(id) {
    const it = this.#iterators.get(id);
    if (!it) return null;
    const { of, at } = it;
    it.at += typeof of.v === 'string' ? String.fromCodePoint(of.v.codePointAt(at) ?? 0).length : 1;
    return { of, at };
  }

  // --- Maps ---

  addMap(id) {
    this.#maps.set(id, new Map());
  }
  /** Key -> node, for a Map that the script made. */
  mapOf = (v) => (v instanceof Ref ? this.#maps.get(v.id) : undefined);
  static keyOf = (key) => (key?.v instanceof Ref ? `object ${key.v.id}` : key?.v);

  // --- Functions that move entries ---

  /** `gave` is what V8 says came out. True when it is known where each entry is now. */
  change(name, v, given, gave) {
    if (!isArray(v)) return false;
    const length = this.lengthOf(v);
    const numbers = given.map((g) => g.v);
    switch (name) {
      case 'push':
        if (!isWhole(gave)) return false;
        given.forEach((node, n) => this.#put(v.id, gave - given.length + n, node));
        this.setLength(v, gave);
        return true;
      case 'pop':
        if (length === undefined) return false;
        this.#fields.get(v.id)?.delete(length - 1);
        this.setLength(v, Math.max(length - 1, 0));
        return true;
      case 'unshift':
        if (!isWhole(gave) || !this.#move(v.id, (n) => n + given.length)) return false;
        given.forEach((node, n) => this.#put(v.id, n, node));
        this.setLength(v, gave);
        return true;
      case 'shift':
        if (length === undefined || !this.#move(v.id, (n) => (n ? n - 1 : null))) return false;
        this.setLength(v, Math.max(length - 1, 0));
        return true;
      case 'reverse':
        return length !== undefined && this.#move(v.id, (n) => length - 1 - n);
      case 'splice':
        return this.#splice(v, given.slice(2), placeIn(length, numbers[0]), length, gave);
      default:
        return false;
    }
  }
  #splice(v, added, start, length, gone) {
    const removed = isArray(gone) ? Number(gone.about) : NaN;
    if (start === null || !isWhole(removed)) return false;
    const fields = this.#fields.get(v.id) ?? new Map();
    for (let n = 0; n < removed && fields.size; n++)
      if (fields.has(start + n)) this.#put(gone.id, n, this.at(v.id, start + n));
    const by = added.length - removed;
    const place = (n) => (n < start ? n : n < start + removed ? null : n + by);
    if (!this.#move(v.id, place)) return false;
    added.forEach((node, n) => this.#put(v.id, start + n, node));
    this.setLength(v, length + by);
    return true;
  }
  /** `parts` are lists, whose entries are taken, and `{ node }` for one entry. */
  copy(into, parts) {
    let at = 0;
    for (const [n, part] of parts.entries()) {
      if (part.node) {
        this.#put(into.id, at++, part.node);
        continue;
      }
      for (const [key, node] of this.all(part.list.id) ?? []) if (isWhole(key)) this.#put(into.id, at + key, node);
      at += this.lengthOf(part.list) ?? NaN;
      if (Number.isNaN(at) && n < parts.length - 1) return false;
    }
    return true;
  }
  /** What slice(start, end) of a list gives. */
  slice(into, v, given) {
    const length = this.lengthOf(v);
    const start = placeIn(length, given[0]?.v ?? 0);
    const end = placeIn(length, given[1]?.v ?? length);
    if (start === null || end === null) return false;
    for (const [key, node] of this.all(v.id) ?? [])
      if (isWhole(key) && key >= start && key < end) this.#put(into.id, key - start, node);
    return true;
  }
  /** Nobody knows any more which entry is which. Objects stay, because what is in them is still in the list. */
  mix(v) {
    const fields = this.#fields.get(v.id);
    for (const [key, node] of fields ?? []) if (isWhole(key) && !(node.v instanceof Ref)) fields.delete(key);
  }

  #put(id, key, node) {
    if (!this.#fields.has(id)) this.#fields.set(id, new Map());
    this.#fields.get(id).set(key, node);
    this.#chosen.get(id)?.since.add(key);
  }
  #move(id, place) {
    this.#chosen.get(id)?.since.clear(); // Which ones were written later is not moved along
    const fields = this.#fields.get(id);
    if (!fields?.size) return true;
    if (fields.size > MOST_MOVED) return false;
    const moved = [...fields].map(([key, node]) => [isWhole(key) ? place(key) : key, node]);
    fields.clear();
    for (const [key, node] of moved) if (key !== null) fields.set(key, node);
    return true;
  }
}

/** A value, and what chose that it stands where it was found. */
export const picked = (node, by) => ({ op: 'picked', args: [node, by], v: node.v });

/** A number as V8 takes it for a place: cut towards zero, and what is no number is 0. Anything else stays. */
export const cutPlace = (n) => (typeof n === 'number' ? Math.trunc(n) || 0 : n);

/** A place as slice and splice count it, from the end when it is negative. Null when it cannot be told. */
export function placeIn(length, n) {
  if (typeof n !== 'number' || length === undefined) return null;
  const at = cutPlace(n);
  return at < 0 ? Math.max(length + at, 0) : Math.min(at, length);
}
