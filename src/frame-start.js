// What an interpreter began a program with, as far as src/call-frames.js may go by it: which lists are only its own,
// and the plain values that it set itself.
import { Ref } from './shadow.js';

const MOST_LETTERS = 200; // Of a text that stands in the code of the program instead of its place
const PLAIN = new Set(['number', 'boolean', 'undefined', 'object']);
const LISTS = new Set(['Array', 'object']);

export class FrameStart {
  #run;
  #initial;
  #guests;
  #before;
  #listed;
  #picked; // Numbers of the objects that an input found among others
  #own; // Numbers of the objects that only the interpreter has
  #setUp; // The same with those that it was made with
  #names; // Of everything that was looked up in an object
  #inside = new Map(); // Number of an object -> numbers of the objects that lay in it
  constructor({ run, initial }, guests, { before, listed, picked }) {
    [this.#run, this.#initial, this.#guests, this.#before] = [run, initial, guests, before];
    [this.#listed, this.#picked] = [listed, picked];
  }
  // What lay in a place, or nothing where that is not known: { list: number of an object that only the interpreter has,
  // isTaken: it came in there }, or { value, isSaid, isSure }. `isSaid`: the value stands in the code of the page.
  // `isSure`: the code of the interpreter says so, and no other run can begin with something else. `isGiven`: a number
  // that came in, but in an object that the code of the page made, such as the size of the first frame.
  variable(name) {
    const { variables } = this.#initial;
    return variables.has(name) ? this.#about(variables.get(name), this.#placeOf(name)) : undefined;
  }
  // In a scope it has the number of that there, see BeforeRun.
  #placeOf(name) {
    const scope = this.#run.scopes.get(name);
    return scope === undefined ? name : `${scope}.${name.slice(name.lastIndexOf('.') + 1)}`;
  }
  slot(id, key) {
    const place = `${id}.${key}`;
    return this.#initial.cells.has(place) ? this.#about(this.#initial.cells.get(place), place) : undefined;
  }
  /**
   * The value that the code of the page put into an entry of a list that only the interpreter has, or undefined. Also
   * of one that it was made with, `new VM(['a', 'b'])`, if the call that runs the program brings something else.
   */
  saidIn(list, key) {
    if (this.#before.isPicked(list, this.#picked)) return undefined;
    this.#setUp ??= this.#findOwn(true);
    const { isSaid, value } = (this.#setUp.has(String(list.id)) && this.slot(String(list.id), key)) || {};
    return isSaid ? value : undefined;
  }
  object(name) {
    const v = this.#run.things.get(name);
    return v instanceof Ref ? this.#about(v)?.list : undefined;
  }
  // Whether an object is a map in which nothing was before the program began.
  isMap(id) {
    return this.#before.isEmptyMap(id);
  }
  // The numbers of all objects that can be reached from one.
  reachedFrom(id) {
    this.#own ??= this.#findOwn();
    const found = new Set([id]);
    for (const one of found) for (const inner of this.#inside.get(one) ?? []) found.add(inner);
    return found;
  }
  // `place`: where it lies, if that can be told.
  #about(v, place) {
    if (v instanceof Ref)
      return this.#isOwn(v)
        ? { list: String(v.id), isTaken: place !== undefined && !this.#before.isOwn(place) }
        : undefined;
    if (typeof v === 'object' && v !== null) return undefined;
    const isPlain = PLAIN.has(typeof v) || (typeof v === 'string' && v.length <= MOST_LETTERS);
    const isSaid = this.#before.isSaid(place);
    if (isPlain && this.#before.isFixed(place)) return { value: v, isSaid, isSure: true };
    // What an input may have decided is only taken for what it was where the interpreter finds its memory with it.
    const isOwn = this.#before.isOwn(place) && !this.#before.isChosen(place);
    if (isPlain && isOwn && (typeof v !== 'string' || isSaid)) return { value: v, isSaid };
    const isOfCode = this.#before.isOwn(place) || this.#before.isOfCode(place);
    return typeof v === 'number' && isOfCode ? { value: v, isGiven: true } : undefined;
  }
  #isOwn({ id }) {
    this.#own ??= this.#findOwn();
    return this.#own.has(String(id));
  }
  // Every way to such an object has to be known, or it could be changed on another one: a variable that other runs use
  // as well holds it, or an object that others have.
  #findOwn(isSetUp = false) {
    const cells = [...this.#initial.cells];
    while (cells.some(([place, v]) => this.#before.finds(place, v)));
    const own = new Set();
    const ways = []; // { id: what lies there, holder: number of the object with the place, if it is one, isShared }
    const see = (v, holder, isShared = false) => {
      if (!(v instanceof Ref)) return;
      ways.push({ id: String(v.id), holder, isShared });
      if (this.#isCandidate(v, isSetUp)) own.add(String(v.id));
      if (holder === undefined) return;
      if (!this.#inside.has(holder)) this.#inside.set(holder, new Set());
      this.#inside.get(holder).add(String(v.id));
    };
    for (const [name, v] of this.#initial.variables) see(v, undefined, this.#guests.shared.has(name));
    for (const [place, v] of cells) see(v, place.slice(0, place.indexOf('.')));
    for (const v of this.#run.things.values()) see(v);
    for (let size = -1; size !== own.size;) {
      size = own.size;
      for (const { id, holder, isShared } of ways)
        if (isShared || (holder !== undefined && !own.has(holder))) own.delete(id);
    }
    return own;
  }
  // A table of constants that the interpreter was made with, and not what it is to work on: names that the program
  // looks things up with lie in it, `memory['length']`.
  #isTable({ id }) {
    const { cells } = this.#initial;
    this.#names ??= new Set([...cells.keys()].map((place) => place.slice(place.indexOf('.') + 1)));
    return [...cells].some(([p, v]) => p.startsWith(`${id}.`) && typeof v === 'string' && this.#names.has(v));
  }
  #isCandidate(v, isSetUp) {
    const { memory, values } = this.#run;
    if (!LISTS.has(v.what) || !this.#before.isMade(v) || v === memory || v.id === memory?.id) return false;
    const passed = this.#before.isPassed(v);
    if (passed === true || (passed && !(isSetUp && this.#before.isSetUpWith(v)) && !this.#isTable(v))) return false;
    return !this.#listed.has(v.id) && !this.#guests.isShared(v, this.#run) && !values?.includes(v);
  }
}
