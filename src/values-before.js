// What variables hold when a run of an interpreter begins, by the names that the lifted program has for them. Two runs
// can be prepared at the same time: a function that calls itself before its loop has set its own variables by then, and
// those have the same names as the ones of the call. Each run has to find its own.
export class ValuesBefore {
  #values = new Map(); // Name of a variable of a scope, or a cell like `12.3` -> its node
  #registers = new Map(); // Number of a function -> { by: the call that holds them or null, values: name -> node }
  #covered = new Map(); // Number of a call -> the registers of the one around it, of the same function
  #later = new Map(); // Object and field -> { name, node, runs }, for objects that only a later run uses

  enter({ id, code }) {
    const held = this.#registers.get(code.number);
    if (held && held.by !== null) this.#covered.set(id, held);
    this.#registers.set(code.number, { by: id, values: held?.by === null ? held.values : new Map() });
  }
  leave({ id, code }) {
    const around = this.#covered.get(id);
    this.#covered.delete(id);
    const held = this.#registers.get(code.number);
    if (around) this.#registers.set(code.number, around);
    else if (held?.by === id) held.by = null;
  }
  put({ id, code }, name, node) {
    if (!this.#registers.has(code.number)) this.#registers.set(code.number, { by: id, values: new Map() });
    this.#registers.get(code.number).values.set(name, node);
  }
  set(name, node) {
    this.#values.set(name, node);
  }
  delete(name) {
    this.#values.delete(name);
  }
  /** A variable of a scope. `cell`: the scope and the variable, `runs`: those that use it, `next`: the next run. */
  write(cell, name, node, runs, next) {
    this.#later.delete(cell);
    const isLater = !runs.has(next) && [...runs].some((run) => run > next);
    if (isLater) this.#later.set(cell, { name, node, runs });
    else this.#values.set(name, node);
  }
  /** A run begins, and what was kept for it gets its name. */
  begin(run) {
    for (const { name, node, runs } of this.#later.values()) if (runs.has(run)) this.#values.set(name, node);
  }
  /** All of them as [name, node]. */
  *[Symbol.iterator]() {
    yield* this.#values;
    for (const { values } of this.#registers.values()) yield* values;
  }
}
