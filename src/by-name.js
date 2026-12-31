// Which variable is meant where V8 looks one up by its name. It does so in functions with a direct eval, and in the
// code that a direct eval made: a handler made from the text `0,function (at) { out = r[2]; p = -1; }` writes `out` and
// `p` that way. The trace tells the name and the value then, but not whose variable it is.
//
// All others use the place of a variable, a slot of a context. So when a slot holds another value than it had and no
// write was seen, and just one name was given this value since, then the name means that slot. The first time this
// shows only at the next read. A recording is read several times, so what was found is kept for the next pass.
//
// A variable that a direct eval made (`var q = r * 2` in its text) has no slot at all. A name whose value is read by
// the name again, with no slot known for it, is taken for one of these from the next pass on.
//
// A variable of a script that is not in the trace has a slot that nobody was seen writing. The first read by its name
// says what it holds, and from then on it is a place as well, called by its name. It is the same variable as long as it
// holds what it held: another value without a write means another variable of this name.
const VARIABLES = 'eval'; // The context that these are said to be in
const UNSEEN = 'before'; // And those that nobody was seen writing, with a number behind it for each one of a name
const made = new WeakMap(); // Records -> names of such variables
const found = new WeakMap(); // Records -> Map position of the write in the trace -> { context, slot }

/** What the walks until now found, for one elsewhere. */
export const namesOf = (records) => ({
  places: found.get(records) ?? new Map(),
  names: made.get(records) ?? new Set(),
});
/** What a walk elsewhere found, for the next one here. */
export function giveNames(records, places, names) {
  found.set(records, places);
  made.set(records, names);
}

export class ByName {
  #at = new Map(); // Name -> its place, as far as it is known now
  #open = new Map(); // Name -> { v, node, writes }: the last value it was given, and the writes since the last read
  #slots = new Map(); // Slot -> what it held last in each context
  constructor(records, isSame) {
    if (!found.has(records)) found.set(records, new Map());
    if (!made.has(records)) made.set(records, new Set());
    this.found = found.get(records);
    this.made = made.get(records);
    this.isSame = isSame;
  }
  /** A write by name, at a position in the trace. Gives { context, slot } if it is known where to. */
  write(name, node, position) {
    const known = this.found.get(position) ?? this.#at.get(name);
    const place = known ?? this.#ofEval(name);
    const writes = [...(this.#open.get(name)?.writes ?? []).slice(-MOST), position];
    this.#open.set(name, { v: node.v, node, writes });
    // By its name alone it can still turn out to have a slot that is read later.
    if (isUnseen(known)) this.#keep(known, node.v);
    else if (known) this.#settle(name, known, node.v);
    else if (place) this.#keep(place, node.v);
    return place;
  }
  /** Where a read by name found its value: the bytecode names the slot, but not the context. */
  read(name, slot, v) {
    const isIt = (place) =>
      place && (slot === undefined || place.slot === slot || isUnseen(place)) && this.#holds(place, v);
    if (isIt(this.#at.get(name))) return this.#at.get(name);
    if (slot === undefined) return this.readOfEval(name, v);
    const context = this.#slots.get(slot)?.onlyWith(v, this.isSame);
    if (context === undefined) return undefined;
    const place = { context, slot };
    this.#at.set(name, place);
    return place;
  }
  /**
   * The place of a variable whose slot is named and holds something that nobody was seen writing. Undefined if several
   * hold this value, seen or not: then it is not known which one is meant.
   */
  readUnseen(name, slot, v) {
    if (this.#slots.get(slot)?.allWith(v, this.isSame).length) return undefined;
    const held = this.#slots.get(name);
    const those = held?.allWith(v, this.isSame) ?? [];
    if (those.length > 1) return undefined;
    const place = { context: those[0] ?? `${UNSEEN}${held?.size ?? 0}`, slot: name };
    this.#keep(place, v);
    this.#at.set(name, place);
    return place;
  }
  /**
   * Where a read by name inside of `with` found its value. V8 names no slot there, so it is the only one of all that
   * holds this value, or undefined.
   */
  readInWith(name, v) {
    const known = this.#at.get(name);
    if (known) return this.#holds(known, v) ? known : undefined;
    const all = [...this.#slots].flatMap(([slot, held]) =>
      held.allWith(v, this.isSame).map((context) => ({ context, slot })),
    );
    if (all.length !== 1) return undefined;
    this.#at.set(name, all[0]);
    return all[0];
  }
  #ofEval(name) {
    return this.made.has(name) ? { context: VARIABLES, slot: name } : undefined;
  }
  /** The place of a variable that an eval made, or of a global one that its code wrote by the name alone. */
  readOfEval(name, v) {
    const place = this.#ofEval(name);
    if (place) return this.#holds(place, v) ? place : undefined;
    if (this.#open.has(name) && this.isSame(this.#open.get(name).v, v)) this.made.add(name);
    return undefined;
  }
  /** A write by place. */
  wrote(context, slot, v) {
    this.#keep({ context, slot }, v);
  }
  /** A read by place. Gives the node that was written there by name, if that was not known until now. */
  look(context, slot, v) {
    const place = { context, slot };
    const wasKnown = !!this.#slots.get(slot)?.has(context);
    const isAsBefore = this.#holds(place, v);
    this.#keep(place, v);
    if (!wasKnown || isAsBefore) return undefined;
    const names = [...this.#open].filter(([, open]) => this.isSame(open.v, v));
    if (names.length !== 1) return undefined;
    const [[name, { node, writes }]] = names;
    for (const n of writes) this.found.set(n, place);
    this.made.delete(name);
    this.#settle(name, place, v);
    return node;
  }
  #settle(name, place, v) {
    this.#at.set(name, place);
    this.#open.delete(name);
    this.#keep(place, v);
  }
  #holds({ context, slot }, v) {
    const held = this.#slots.get(slot);
    return !!held?.has(context) && this.isSame(held.get(context), v);
  }
  #keep({ context, slot }, v) {
    if (!this.#slots.has(slot)) this.#slots.set(slot, new Slot());
    this.#slots.get(slot).set(context, v);
  }
}
const isUnseen = (place) => String(place?.context).startsWith(UNSEEN);
const MOST = 100_000; // Writes that wait for a read

// Each call of a function can make a context, so a slot has as many as the trace is long. Which of them holds a value
// is asked at every read by name.
const MINUS_ZERO = Symbol('-0'); // A Map takes it for 0
const keyOf = (v) => (Object.is(v, -0) ? MINUS_ZERO : v);
class Slot {
  #held = new Map(); // Context -> value
  #with = null; // Value -> the contexts that hold it. Only for slots that are asked for
  get size() {
    return this.#held.size;
  }
  has(context) {
    return this.#held.has(context);
  }
  get(context) {
    return this.#held.get(context);
  }
  set(context, v) {
    if (this.#with && this.#held.has(context)) {
      const before = keyOf(this.#held.get(context));
      const those = this.#with.get(before);
      those.delete(context);
      if (!those.size) this.#with.delete(before);
    }
    this.#held.set(context, v);
    if (this.#with) this.#add(context, v);
  }
  #add(context, v) {
    const key = keyOf(v);
    if (!this.#with.has(key)) this.#with.set(key, new Set());
    this.#with.get(key).add(context);
  }
  /** The one context that holds this value, or undefined if there is none or there are several. */
  onlyWith(v, isSame) {
    const all = this.allWith(v, isSame);
    return all.length === 1 ? all[0] : undefined;
  }
  /** The contexts that hold this value. */
  allWith(v, isSame) {
    if (!this.#with) {
      this.#with = new Map();
      for (const [context, held] of this.#held) this.#add(context, held);
    }
    const all = [this.#with.get(keyOf(v))];
    // A long text is cut in the trace, so another value can be the same one.
    if (v instanceof Object && v.length !== undefined)
      for (const [held, those] of this.#with) if (typeof held === 'string' && isSame(held, v)) all.push(those);
    return all.flatMap((those) => [...(those ?? [])]);
  }
}
