// The unknown values of formulas that are not free of each other. r[x] and r[y] are one value when x and y are the
// same, so an input that has two values for that one place cannot exist, and refutes nothing. And two calls of
// Math.random() are two values, although they have the same words.
import { calculate, inside, isCalculated, isTextMethod, unknownsOf } from './expression.js';
import { text, walk } from './formula.js';

const LETTER = 'charCodeAt';
// What these give at each call is not known, but it lies between two numbers.
const CLOCKS = { 'random()': (v) => (v >>> 0) / 2 ** 32, 'now()': (v) => Math.abs(v) };

/** Thrown when nobody can tell whether two readings are of one place. */
export class Unsettled extends Error {
  name = 'Unsettled';
}

// What is read or called: { what, object, keys }, or null for a plain name.
function readingOf(f) {
  const [op, ...rest] = f;
  if (op === 'cell') return { what: 'cell', object: rest[0], keys: [rest[1]] };
  if (op === 'char') return { what: LETTER, object: rest[0], keys: [rest[1]] };
  if (op !== 'call') return null;
  const [name, self, ...keys] = rest;
  if (self && name === LETTER) return { what: LETTER, object: self, keys: [keys[0] ?? ['num', 0]] };
  return { what: `${name}()`, object: self ?? null, keys };
}
const isCall = (f) => f[0] === 'call' && f[1] !== LETTER && !(f[2] && isTextMethod(f[1]));

/** The calls in some formulas that can give something else each time, or change what is read after them. */
export function callsIn(formulas, kinds) {
  const found = formulas.flatMap((f) => [...walk(f)]).filter((g) => isCall(g) && !isCalculated(g, kinds));
  return [...new Set(found.map(text))];
}

const constantKey = (f) => (f[0] === 'num' ? String(f[1]) : null);
// Whether two formulas can stand for one key. Two constants say it themselves.
function canBeOneKey(a, b) {
  const [p, q] = [constantKey(a), constantKey(b)];
  return p === null || q === null || p === q;
}
// Two names can stand for one object, but they need not, so an input with two values for them can exist.
function canBeOneObject(a, b) {
  if (!a || !b) return a === b;
  if (text(a) === text(b)) return true;
  if (a[0] === '?') return canBeOneObject(a[2], b) || canBeOneObject(a[3], b);
  if (b[0] === '?') return canBeOneObject(b, a);
  if (a[0] === 'var' || b[0] === 'var') return !['var', 'cell', 'call', 'char', 'num'].includes(a[0] === 'var' ? b[0] : a[0]); // prettier-ignore
  const [p, q] = [readingOf(a), readingOf(b)];
  return !p || !q || canBeOnePlace(p, q);
}
const canBeOnePlace = (p, q) =>
  p.what === q.what &&
  p.keys.length === q.keys.length &&
  p.keys.every((k, n) => canBeOneKey(k, q.keys[n])) &&
  canBeOneObject(p.object, q.object);

export class Readings {
  unknowns; // Text -> the part of the formula, for every value that has to be chosen
  pairs = []; // [[f, g]]: two readings that can be of one place
  #kinds;
  #order = []; // Readings whose place matters, each behind those inside it
  #lengths = new Map(); // Text of an object -> the readings of its letters, when its length is read as well
  #mixed = []; // Objects that are read as a text in several ways
  constructor(formulas, kinds = {}) {
    this.#kinds = kinds;
    this.unknowns = unknownsOf(formulas, kinds);
    const placed = new Set();
    // What says where a reading is becomes a chosen value too, and may be a reading itself.
    for (let isMore = true; isMore;) {
      isMore = false;
      const all = [...this.unknowns].map(([key, f]) => ({ key, f, reading: readingOf(f) })).filter((r) => r.reading);
      this.pairs = [];
      for (const [n, p] of all.entries()) {
        for (const q of all.slice(n + 1)) {
          if (!canBeOnePlace(p.reading, q.reading)) continue;
          this.pairs.push([p.f, q.f]);
          for (const { key, reading } of [p, q]) {
            if (placed.has(key)) continue;
            placed.add(key);
            const where = [reading.object, ...reading.keys].filter((g) => g && g[0] !== 'var');
            const names = reading.keys.filter((g) => g[0] === 'var');
            for (const [name, g] of unknownsOf([...where, ...names], kinds)) {
              if (this.unknowns.has(name)) continue;
              this.unknowns.set(name, g);
              isMore = true;
            }
          }
        }
      }
    }
    const add = (f) => {
      if (this.#order.some((g) => text(g) === text(f))) return;
      for (const g of inside(f)) for (const h of walk(g)) if (placed.has(text(h))) add(h);
      this.#order.push(f);
    };
    for (const key of placed) add(this.unknowns.get(key));
    this.#readText();
    this.clocks = [...this.unknowns].flatMap(([key, f]) => {
      const make = f[0] === 'call' && f.length <= 3 && CLOCKS[readingOf(f).what];
      return make ? [[key, make]] : [];
    });
    this.isFree = !this.#order.length && !this.#lengths.size && !this.clocks.length;
  }

  // The letters of a text and its length belong together: a letter that was read is inside.
  #readText() {
    const objects = Map.groupBy(
      [...this.unknowns.values()].filter((f) => readingOf(f)?.object),
      (f) => text(readingOf(f).object),
    );
    for (const [object, list] of objects) {
      const isLength = (f) => f[0] === 'cell' && constantKey(f[2]) === 'length';
      const letters = list.filter((f) => readingOf(f).what === LETTER);
      const others = list.filter((f) => !letters.includes(f) && !isLength(f) && !isCall(f));
      const isRead = letters.length || others.some((f) => f[0] === 'call');
      if (isRead && others.length && list.length > 1) this.#mixed.push(object);
      else if (letters.length && letters.length < list.length) {
        const length = list.find(isLength);
        if (!length) continue;
        this.#lengths.set(text(length), letters);
        for (const f of letters)
          for (const [name, g] of unknownsOf([readingOf(f).keys[0]], this.#kinds)) this.unknowns.set(name, g);
      }
    }
  }
  /** Why an input that refutes may be one that cannot exist, or undefined. */
  get doubt() {
    if (!this.#mixed.length) return undefined;
    return `${this.#mixed.join(', ')} is read in several ways, and whether one text gives all these values was not looked at. With the kind text it is calculated`;
  }

  // Words that are the same for two readings exactly if they are of one place.
  #placeOf(f, values) {
    const { what, object, keys } = readingOf(f);
    const at = keys.map((key) => {
      const v = calculate(key, values, this.#kinds);
      if (what === 'cell') return JSON.stringify(String(v));
      if (what === LETTER) return String(Math.trunc(Number(v)) || 0);
      return `${typeof v} ${JSON.stringify(String(v))}`;
    });
    return `${object ? this.#objectOf(object, values) : ''} ${what}[${at}]`;
  }
  #objectOf(f, values) {
    if (f[0] === '?') return this.#objectOf(calculate(f[1], values, this.#kinds) ? f[2] : f[3], values);
    if (f[0] === '&&' || f[0] === '||') throw new Unsettled(`which object ${text(f)} is depends on what it is`);
    if (isCalculated(f, this.#kinds)) {
      const v = calculate(f, values, this.#kinds);
      return `${typeof v} ${JSON.stringify(String(v))}`;
    }
    return readingOf(f) ? `(${this.#placeOf(f, values)})` : f[1];
  }

  /**
   * The input with one value for each place, or null when there is no such input of these kinds. `isOfKind` tells
   * whether a value can stand for a name.
   */
  settle(input, isOfKind) {
    if (this.isFree) return input;
    const values = new Map(input);
    for (const [key, make] of this.clocks) values.set(key, make(values.get(key)));
    const places = new Map();
    for (const f of this.#order) {
      const key = text(f);
      const place = this.#placeOf(f, values);
      if (!places.has(place)) places.set(place, values.get(key));
      else if (isOfKind(places.get(place), key)) values.set(key, places.get(place));
      else return null;
    }
    for (const [length, letters] of this.#lengths) {
      const most = values.get(length);
      const isInside = (f) => {
        const at = Math.trunc(Number(calculate(readingOf(f).keys[0], values, this.#kinds))) || 0;
        return at >= 0 && at < most;
      };
      if (!letters.every(isInside)) return null;
    }
    return values;
  }

  /** For a solver: [[f, g, keys of f, keys of g]], when two readings are one as soon as their keys are the same. */
  rules() {
    return this.pairs.flatMap(([f, g]) => {
      const [p, q] = [readingOf(f), readingOf(g)];
      const isOneObject = p.object === q.object || (p.object && q.object && text(p.object) === text(q.object));
      return isOneObject ? [[f, g, p.keys, q.keys]] : [];
    });
  }
}
