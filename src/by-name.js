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
const VARIABLES = 'eval'; // The context that these are said to be in
const made = new WeakMap(); // Records -> names of such variables
const found = new WeakMap(); // Records -> Map position of the write in the trace -> { context, slot }

export class ByName {
  #at = new Map(); // Name -> its place, as far as it is known now
  #open = new Map(); // Name -> { v, node, writes }: the last value it was given, and the writes since the last read
  #values = new Map(); // Place -> what it held last
  #contexts = new Map(); // Slot -> the contexts in which it was used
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
    if (known) this.#settle(name, known, node.v);
    else if (place) this.#keep(place, node.v);
    return place;
  }
  /** Where a read by name found its value: the bytecode names the slot, but not the context. */
  read(name, slot, v) {
    const isIt = (place) => place && (slot === undefined || place.slot === slot) && this.#holds(place, v);
    if (isIt(this.#at.get(name))) return this.#at.get(name);
    if (slot === undefined) return this.readOfEval(name, v);
    const those = [...(this.#contexts.get(slot) ?? [])].map((context) => ({ context, slot })).filter(isIt);
    if (those.length !== 1) return undefined;
    this.#at.set(name, those[0]);
    return those[0];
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
    const wasKnown = this.#values.has(keyOf(place));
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
  #holds(place, v) {
    const key = keyOf(place);
    return this.#values.has(key) && this.isSame(this.#values.get(key), v);
  }
  #keep(place, v) {
    this.#values.set(keyOf(place), v);
    if (!this.#contexts.has(place.slot)) this.#contexts.set(place.slot, new Set());
    this.#contexts.get(place.slot).add(place.context);
  }
}
const MOST = 100_000; // Writes that wait for a read
const keyOf = ({ context, slot }) => `${context}.${slot}`;
