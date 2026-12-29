// A program that puts handlers into other places changes what its own numbers mean: which handler a number leads to is
// a state then and not a table. An address is only the same instruction if the handlers that are used from there on,
// before they are replaced, are the same ones.
const known = new WeakMap(); // Steps -> their HandlerStates, which each function of the program asks for
const placeOf = (step) => `${step.run} ${step.pc}`;

export class HandlerStates {
  #live = new Map(); // Address -> Set of the places whose handler is used from there on
  #first = new Map(); // Place -> the handler that was in it at the beginning, as far as anything shows it
  #put = new Set(); // Places that got a handler while the program ran
  #several = new Set(); // Those that had more than one kind of handler
  #puts = new Set(); // Kinds of instructions that put handlers
  static of(steps) {
    if (!known.has(steps)) known.set(steps, new HandlerStates(steps));
    return known.get(steps);
  }
  constructor(steps) {
    const contents = new Map(); // Place -> the handlers that were seen in it
    const saw = (place, handler) => contents.set(place, (contents.get(place) ?? new Set()).add(handler));
    for (const { from, puts, kind } of steps) {
      if (from && !contents.has(from[0])) this.#first.set(...from);
      for (const [place, handler, was] of puts ?? []) {
        if (was !== null && !contents.has(place)) this.#first.set(place, was);
        if (was !== null) saw(place, was);
        saw(place, handler);
        this.#put.add(place);
        this.#puts.add(kind);
      }
      if (from) saw(...from);
    }
    if (!this.#put.size) return;
    for (const [place, all] of contents) if (all.size > 1) this.#several.add(place);
    this.#findLive(steps);
    this.steps = steps;
  }
  get isFixed() {
    return !this.#put.size;
  }
  putsAny(kind) {
    return this.#puts.has(kind);
  }
  // Goes back over the recorded order of the addresses until nothing is added, also into and out of inner runs.
  #findLive(steps) {
    const about = new Map(); // Address -> { uses, puts, next }
    steps.forEach((step, n) => {
      const at = placeOf(step);
      const puts = new Set(step.puts?.map(([place]) => place));
      if (!about.has(at)) about.set(at, { uses: new Set(), puts, before: new Set() });
      const known = about.get(at);
      if (step.from) known.uses.add(step.from[0]);
      known.puts = known.puts.intersection(puts); // Only what every visit replaces
      if (n) known.before.add(placeOf(steps[n - 1]));
    });
    for (const [at, { uses }] of about) this.#live.set(at, new Set(uses));
    const left = [...about.keys()];
    while (left.length) {
      const at = left.pop();
      for (const earlier of about.get(at).before) {
        const live = this.#live.get(earlier);
        const size = live.size;
        for (const place of this.#live.get(at)) if (!about.get(earlier).puts.has(place)) live.add(place);
        if (live.size > size) left.push(earlier);
      }
    }
  }
  /** Goes along with the steps. Gives for each what the places held before it: Map place -> handler. */
  *walk() {
    const held = new Map(this.#first);
    for (const step of this.steps) {
      yield held;
      for (const [place, handler] of step.puts ?? []) held.set(place, handler);
    }
  }
  /** The places that count at an address. `isAll`: also those that never had more than one kind of handler. */
  at(run, pc, isAll) {
    const live = this.#live.get(placeOf({ run, pc })) ?? new Set();
    return [...live].filter((place) => (isAll ? this.#put : this.#several).has(place));
  }
}
