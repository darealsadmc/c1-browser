// Scopes that one function of the script made more than once, such as those of registers that are closures:
// `function reg(v) { return { get: () => v, set: (w) => (v = w) }; }`. Which of them a call uses is decided by the
// function that is called, and that one the program picks: `R[C[p]].get()`. So such a scope is an object in memory like
// any other. It lies in the function, `R[C[p]].get.<scope 0>`, and its variables are its fields.
//
// A scope that a function finds without a choice keeps its name, and so do those of the handlers: which handler runs is
// what the instruction is. The same holds for the scope of the function with the loop of the interpreter: that one was
// called long before the instruction, so nothing of what it does says which copy is meant, and it is always the same.
import { change } from './formula.js';
import { Ref } from './shadow.js';

export const COPY = 'copied scope';
const SCOPES = 2e9; // Numbers of such scopes, behind those of all objects and of the programs in pieces
/** The object for the scope that V8 gave a number. */
export const copyOf = (id) => new Ref(SCOPES + id, COPY, `c${id}`);
/** The name that the trace has for an object with this number: such a scope is `c20` there. */
export const tracedName = (id) => (Number(id) >= SCOPES ? `c${Number(id) - SCOPES}` : String(id));

/** The name under which a function holds the scope it was made in, or with `level` 1 the one around that. */
export const scopeKey = (level) => `<scope ${level}>`;
export const levelOf = (key) => Number(/\d+/.exec(key)[0]);
export const isScopeKey = (key) => typeof key === 'string' && /^<scope \d+>$/.test(key);

export class ScopeCopies {
  #seen = new Map(); // Run, function and level -> numbers of the scopes that were found there
  #own = new Map(); // Run and level -> numbers of the scopes that the function with the loop used there
  #places = new Map(); // Number of a function -> the place of its code
  #several = new Set(); // Function and level
  #copied = new Set();
  #ids = new Set(); // Numbers of the scopes that are objects
  #sites = new Map(); // Where functions were called that a lookup gave -> their numbers
  #busy = new Set(); // Numbers of those that did more than read and write
  #guests = new Set(); // Places of functions of the program: they run the interpreter again
  #made = new Map(); // Run -> Map place of a function -> how many of it were made there
  /** `callee`: the node of the function that runs, `scope`: what it found `level` scopes outside of its own code. */
  found(run, { number, script, start }, callee, level, scope) {
    this.#places.set(number, `${script}:${start}`);
    if (callee.op !== 'cell' || !(callee.v instanceof Ref)) return;
    const key = `${run}:${number}:${level}`;
    if (!this.#seen.has(key)) this.#seen.set(key, new Set());
    this.#seen.get(key).add(scope.id);
  }
  /** The function with the loop of the interpreter uses it. */
  isOfLoop(run, level, scope) {
    const key = `${run}:${level}`;
    if (!this.#own.has(key)) this.#own.set(key, new Set());
    this.#own.get(key).add(scope.id);
  }
  get isAny() {
    return this.#several.size > 0;
  }
  /** Whether the program picked one of several, and it was that of the loop, which has a name of its own. */
  isOwnPicked = false;
  /** Whether a function was found with several scopes at this level, so that which one it is has to be said. */
  isSeveral({ number }, level) {
    return this.#several.has(`${number}:${level}`);
  }
  /** A function that was looked up under a calculated name runs. `site`: where the interpreter calls it. */
  calledFrom(site, { number }) {
    if (!this.#sites.has(site)) this.#sites.set(site, new Set());
    this.#sites.get(site).add(number);
  }
  /** It does more than to use its variables. */
  isBusy({ number }) {
    this.#busy.add(number);
  }
  /** It runs the interpreter again. What it is made with says which one it is, see src/guests.js. */
  isGuest({ script, start }) {
    this.#guests.add(`${script}:${start}`);
  }
  makes(run, { about }) {
    if (!this.#made.has(run)) this.#made.set(run, new Map());
    this.#made.get(run).set(about, (this.#made.get(run).get(about) ?? 0) + 1);
  }
  /** Whether a run made several functions of the program with this code: their name does not say which is which. */
  isOneOfMany({ about }) {
    return this.#guests.has(about) && [...this.#made.values()].some((all) => all.get(about) > 1);
  }
  /** Whether a function is one of those that there are copies of. `about`: the place of its code. */
  isCopied(about) {
    return this.#copied.has(about);
  }
  settle() {
    const numberOf = ([key]) => Number(key.split(':')[1]);
    const several = [...this.#seen].filter(
      (one) => one[1].size > 1 && !this.#guests.has(this.#places.get(numberOf(one))),
    );
    for (const [key, ids] of several) {
      this.#several.add(key.slice(key.indexOf(':') + 1));
      for (const id of ids) this.#ids.add(id);
    }
    for (const ids of this.#own.values()) if (ids.size === 1) for (const id of ids) this.#ids.delete(id);
    const copied = several.map(numberOf);
    this.#copied = new Set(copied.map((number) => this.#places.get(number)));
    // Where other functions are called too, what one of them does is no formula for the instruction: they are the
    // program's, such as those of `F[c[p++]](x)`.
    const mixed = new Set([...this.#sites.values()].filter((all) => all.size > 1).flatMap((all) => [...all]));
    this.accessors = new Set(copied.filter((number) => !mixed.has(number) && !this.#busy.has(number)));
  }
  accessors = new Set(); // Functions that only give and take what lies in such a scope: they belong to the interpreter
  has(id) {
    return this.#ids.has(id);
  }
}

/**
 * Gives the scopes that always lie at the same place a name of their own, in `instructions` as blockOf() makes them:
 * the way there, `R[3].get.<scope 0>`, is no code. `tables` is what src/instructions.js knows of places, `cells` what
 * was in memory when each run began, `steps` those of the recording. Gives null if there are none, else
 * { isOut(f), isSure }: whether something else than these instructions can reach the scope that a formula stands for,
 * since a function that is handed on takes its scope with it, and whether nothing at all is handed on.
 */
export function nameScopes(instructions, tables, cells, steps) {
  let isAny = false;
  const named = (f) =>
    change(f, (g) => {
      if (g[0] !== 'cell' || g[2][0] !== 'num' || !isScopeKey(g[2][1])) return g;
      isAny = true;
      return tables.scope(g) ?? g;
    });
  for (const { ways } of instructions)
    for (const w of ways) {
      w.conditions = w.conditions.map(([f, ...rest]) => [named(f), ...rest]);
      w.calls = w.calls.map(named);
      w.effects = w.effects.map((e) => ({ ...e, f: named(e.f), to: named(e.to) }));
      if (w.end.returns) w.end = { ...w.end, returns: named(w.end.returns) };
    }
  if (!isAny) return null;
  const holds = new Map(); // Number of an object -> what is in it, as [key, object]
  for (const all of cells)
    for (const [place, v] of all) {
      if (!(v instanceof Ref)) continue;
      const at = place.indexOf('.');
      const id = place.slice(0, at);
      if (!holds.has(id)) holds.set(id, []);
      holds.get(id).push([place.slice(at + 1), v]);
    }
  // Those that a function outside of the VM wrote to.
  const aside = steps.flatMap((step) => step.stretches.flatMap((x) => [...x.aside].map(([place]) => place ?? '')));
  const changed = new Set(aside.map((place) => place.slice(0, place.indexOf('.'))));
  const out = new Map(); // Number -> object that a value of the program can be, or that is in one
  const add = (v) => v instanceof Ref && out.set(String(v.id), v);
  // What a formula can stand for during the run. What is chosen out of a list by a number can be each of its entries,
  // and `list[n].get` the function in each of them: that `n` was 2 when the run began says nothing about later.
  const objectsOf = (f) => {
    const known = tables.valuesOf(f).filter((v) => v instanceof Ref);
    if (f[0] !== 'cell') return known;
    const key = f[2][0] === 'num' ? String(f[2][1]) : null;
    const inside = objectsOf(f[1]).flatMap((v) => holds.get(String(v.id)) ?? []);
    return [...new Set([...known, ...inside.filter(([name]) => key === null || name === key).map(([, v]) => v)])];
  };
  // What is only looked into goes nowhere, and neither does the list in `list[n]`.
  const see = (f, isValue) => {
    if (f[0] === 'cell') {
      see(f[1], false);
      see(f[2], true);
    } else for (const part of f.slice(1)) if (Array.isArray(part)) see(part, true);
    if (!isValue || !['var', 'object', 'cell'].includes(f[0])) return;
    for (const v of objectsOf(f)) add(v);
  };
  for (const { ways } of instructions)
    for (const w of ways) {
      for (const [f] of w.conditions) see(f, false);
      for (const f of w.calls) for (const part of f.slice(1)) if (Array.isArray(part)) see(part, true);
      for (const { f, to } of w.effects) [see(f, true), see(to, false)];
      if (w.end.returns) see(w.end.returns, true);
    }
  for (const [id] of out) for (const [, v] of holds.get(id) ?? []) add(v);
  return {
    isOut: (f) => objectsOf(f).some((v) => v.what === COPY && (out.has(String(v.id)) || changed.has(String(v.id)))),
    isSure: !out.size,
  };
}
