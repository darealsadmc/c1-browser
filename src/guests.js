// Functions of a VM's program that run the interpreter again, and where each finds what it needs when it begins.
//
// All runs that began at the same address are one function. What it is called with, what it makes for itself and what
// it shares with others is read off the runs: a rule counts only if it holds in every one of them.
import { evaluate, UNKNOWN } from './formula.js';
import { beginningOf, callPlace } from './instructions.js';
import { OWN, WORKED_OUT } from './lift.js';
import { Ref } from './shadow.js';

const isHeld = (place, id) => place?.startsWith(`${id}.`);

export class Guests {
  #lifted;
  #inTime;
  #guests = new Map(); // Kind, program and address -> { name, runs, isInner }
  #closures = new Map(); // Number of a function object -> { guest, maker }
  #made = new Map(); // Program and address -> Map name of the function's code -> name of the guest, or null
  #called = new Map(); // Program and address -> Map which call of the instruction -> [guests]
  #viaObject = new Set(); // Program and address of instructions that called a function object, not the interpreter
  #touched = new Map(); // Number of an object -> runs that used what is in it
  #programs = new Map();
  // `others` are recordings with other input, lifted with `like: lifted`.
  constructor(lifted, index, others = []) {
    this.#lifted = lifted;
    this.#inTime = [...lifted.steps].sort((a, b) => a.at - b.at);
    for (const run of lifted.runs) this.#add(run);
    // It may be one that others call too, and then it is there twice.
    this.main = { ...this.of(lifted.runs[index]), name: 'vm' };
    this.#see();
    this.shared = this.#sharedVariables();
    // The same function in the other recordings: what it found when it began.
    this.elsewhere = others.flatMap((other) => {
      const guests = new Guests(other, 0);
      const runs = other.runs.filter((r) => !r.parent && r.entry === this.main.runs[0].entry);
      return runs.map((r) => beginningOf(r, guests.inTime));
    });
  }
  #at(run, pc) {
    // An interpreter can make the list anew for each call.
    const program = this.#lifted.literalOf(run.program) ?? run.program;
    if (!this.#programs.has(program)) this.#programs.set(program, this.#programs.size);
    return `${this.#programs.get(program)}@${pc}`;
  }
  #add(run) {
    const key = `${run.parent ? 'inner' : 'outer'} ${this.#at(run, run.entry)}`;
    if (!this.#guests.has(key)) {
      const names = [...this.#guests.values()].map((g) => g.name);
      let name = `f${run.entry}`;
      for (let n = 2; names.includes(name); n++) name = `f${run.entry}_${n}`;
      this.#guests.set(key, { key, name, runs: [], isInner: !!run.parent });
    }
    const guest = this.#guests.get(key);
    guest.runs.push(run);
    if (run.parent?.callee instanceof Ref) this.#closures.set(run.parent.callee.id, { guest, maker: null });
  }
  #see() {
    const idOf = (place) => /^\d+(?=\.)/.exec(place ?? '')?.[0];
    const touch = (place, run) => {
      const id = idOf(place);
      if (!id) return;
      if (!this.#touched.has(id)) this.#touched.set(id, new Set());
      this.#touched.get(id).add(run);
    };
    const given = this.#lifted.runs.map(
      ({ parent, values }) => new Set(parent && values?.filter((v) => v instanceof Ref).map((v) => String(v.id))),
    );
    const written = new Set();
    // What a function finds in a list that it was called with came from its caller, also if no instruction put it
    // there: `run(at, stack.splice(-2, 2))`.
    const isGiven = (place, v, run) =>
      v !== undefined &&
      !(v === 0 && place.endsWith('.length')) &&
      given[run.index].has(idOf(place)) &&
      !written.has(place) &&
      !this.isOwnNumber(place);
    for (const step of this.#inTime) {
      const run = this.#lifted.runs[step.run];
      for (const s of step.stretches) {
        for (const [place, v] of s.reads) {
          touch(place, run);
          if (isGiven(place, v, run)) touch(place, this.#lifted.runs[run.parent.run]);
        }
        for (const e of s.effects) {
          touch(e.place, run);
          written.add(e.place);
          const known = e.v instanceof Ref && this.#closures.get(e.v.id);
          if (!known || known.maker) continue;
          known.maker = run;
          const at = this.#at(run, step.pc);
          if (!this.#made.has(at)) this.#made.set(at, new Map());
          const names = this.#made.get(at);
          const code = `${e.v.what}:${e.v.about}`;
          names.set(code, !names.has(code) || names.get(code) === known.guest.name ? known.guest.name : null);
        }
      }
    }
    for (const run of this.#lifted.runs) {
      if (!run.parent) continue;
      const at = this.#at(this.#lifted.runs[run.parent.run], run.parent.step.pc);
      if (!this.#called.has(at)) this.#called.set(at, new Map());
      if (run.parent.callee) this.#viaObject.add(at);
      const calls = this.#called.get(at);
      const { step, nth, call, through } = run.parent;
      const stretch = step.stretches[nth];
      if (!stretch) continue; // The trace ended inside of it
      const place = callPlace(stretch.at, stretch, call);
      if (!calls.has(place)) calls.set(place, { those: new Set(), through });
      calls.get(place).those.add(this.of(run));
    }
  }
  of(run) {
    return this.#guests.get(`${run.parent ? 'inner' : 'outer'} ${this.#at(run, run.entry)}`);
  }
  // The steps of a run and of all runs inside it, as they happened.
  inTime = (run) => {
    const list = this.#inTime;
    let [low, high] = [0, list.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle].at < run.from) low = middle + 1;
      else high = middle;
    }
    let end = low;
    while (end < list.length && list[end].at <= run.until) end++;
    return list.slice(low, end);
  };
  // What a function object that an instruction made does when it is called: Map name of its code -> name of the guest.
  madeAt(run, pc) {
    const names = [...(this.#made.get(this.#at(run, pc)) ?? [])].filter(([, name]) => name);
    return names.length ? new Map(names) : null;
  }
  // The calls of an instruction that ran the interpreter: Map callPlace() -> { name, self, isDirect, through }.
  // `isDirect`: it called the interpreter itself with an address, and no function that the program made. `through`: as
  // src/lift.js has it.
  calledAt(run, pc) {
    const calls = this.#called.get(this.#at(run, pc));
    if (!calls) return null;
    const isDirect = !this.#viaObject.has(this.#at(run, pc));
    return new Map(
      [...calls].map(([n, { those, through }]) => {
        const [guest, ...more] = those;
        return [
          n,
          { name: more.length ? null : guest.name, self: [...those].some((g) => this.#usesThis(g)), isDirect, through },
        ];
      }),
    );
  }
  #usesThis(guest) {
    guest.usesThis ??= guest.runs.some((run) => {
      const self = run.values?.[0];
      if (!(self instanceof Ref)) return false;
      const uses = ([place, v]) => v === self || isHeld(place, self.id);
      return this.inTime(run).some((s) => s.run === run.index && s.stretches.some((x) => [...x.reads].some(uses)));
    });
    return guest.usesThis;
  }
  isHandler(v) {
    return v instanceof Ref && this.#lifted.isHandler(v);
  }
  root(run) {
    return run.parent ? this.root(this.#lifted.runs[run.parent.run]) : run;
  }
  // The run of this function that a run is inside of.
  above(run, guest) {
    let at = run;
    do at = this.#lifted.runs[at.parent?.run];
    while (at && !guest.runs.includes(at));
    return at;
  }
  // The run that made the function object which this one was started with.
  makerOf(run) {
    return this.#closures.get(run.parent?.callee?.id)?.maker ?? null;
  }
  closure(v) {
    return this.#closures.get(v.id)?.guest ?? null;
  }
  // Whether other runs of the same call into the VM use what is in this object.
  isShared(v, run) {
    if (!(v instanceof Ref)) return false;
    return [...(this.#touched.get(String(v.id)) ?? [])].some((r) => r !== run && this.root(r) === this.root(run));
  }
  // Whether the interpreter began a memory with this number, which stands in its code.
  isOwnNumber(cell) {
    return this.#lifted.began.get(cell) === OWN;
  }
  // Whether its code worked this out of no argument, such as the number of the call.
  isWorkedOut(cell) {
    return this.#lifted.began.get(cell) === WORKED_OUT;
  }
  // Variables of the interpreter that are the same ones for a run and the runs inside it.
  #sharedVariables() {
    const users = new Map(); // Name and scope -> runs
    for (const run of this.#lifted.runs) {
      for (const [name, scope] of run.scopes) {
        const key = JSON.stringify([name, scope]);
        if (!users.has(key)) users.set(key, { name, runs: [] });
        users.get(key).runs.push(run);
      }
    }
    const written = new Set();
    for (const s of this.#inTime.flatMap((step) => step.stretches)) for (const e of s.effects) written.add(e.place);
    const isShared = ({ name, runs }) => written.has(name) && runs.length > 1 && runs.some((r) => r.parent);
    return new Set([...users.values()].filter(isShared).map(({ name }) => name));
  }
}

// The name of the place that a formula reads, as src/lift.js has it.
export function cellOf([op, holder, key], at) {
  return op === 'var' ? holder : op === 'cell' ? `${evaluate(holder, at)?.id}.${String(evaluate(key, at))}` : undefined;
}

// Works out where a function finds its values when it begins. `starts`: its runs with what each found, see
// src/instructions.js. `outer(run)`: [{ value(f), names }] for the functions around it, innermost first.
export class Beginning {
  #starts;
  #guests;
  #around;
  taken = new Map(); // Which argument -> its name in the code
  guessed = new Set(); // Names of what may be an argument, or something else that was the same as it each time
  constructor(starts, guests, around) {
    this.#starts = starts;
    this.#guests = guests;
    this.#around = around;
  }
  valuesOf(f) {
    return this.#starts.map(({ run, initial }) => evaluate(f, initial.at({ program: run.memory })));
  }
  cellsOf(f) {
    return this.#starts.map(({ run, initial }) => cellOf(f, initial.at({ program: run.memory })));
  }
  // Text of what stands for these values, one for each run, or null. `name`: what an argument would be called.
  find(values, name, { at, cells = [] } = {}) {
    const known = this.#starts
      .map((start, n) => ({ ...start, v: values[n], cell: cells[n] }))
      .filter(({ v }) => v !== UNKNOWN);
    if (!known.length) return 'undefined';
    const outside = this.#argument(known, name, at) ?? this.#constant(known) ?? this.#outside(known);
    if (outside) return outside;
    if (known.every(({ run, v }) => v instanceof Ref && run.values[0] === v)) return 'this';
    return this.#ownList(known);
  }
  #argument(known, name, at) {
    // A number of the interpreter's own code is no argument, even if it was the same each time.
    if (known.every(({ cell }) => this.#guests.isOwnNumber(cell))) return null;
    const fits = (k) => known.every(({ run, v }) => k < run.values.length && Object.is(run.values[k], v));
    const most = Math.max(...known.map(({ run }) => run.values.length));
    const all = Array.from({ length: most }, (_, k) => k).filter((k) => k > 0 && fits(k));
    // The entry of a list of arguments is that argument; elsewhere it has to be clear which one it is.
    const k = all.includes(at + 1) ? at + 1 : all.length === 1 ? all[0] : undefined;
    if (k === undefined) return null;
    // An object is no coincidence, and two values that both fit are none either, unless the
    // interpreter was seen to calculate one: a counter can be the same as an argument in each recorded call.
    const [{ v }] = known;
    const isChance = known.every((x) => Object.is(x.v, v)) || known.some(({ cell }) => this.#guests.isWorkedOut(cell));
    if (!(v instanceof Ref) && isChance) this.guessed.add(name);
    if (!this.taken.has(k)) this.taken.set(k, name);
    return this.taken.get(k);
  }
  #constant(known) {
    const [{ v }] = known;
    if (v instanceof Ref || typeof v === 'symbol' || !known.every((x) => Object.is(x.v, v))) return null;
    // Nothing says why it was the same each time.
    const mark = v === undefined ? '' : ' /* assumed */';
    return `${typeof v === 'string' ? JSON.stringify(v) : String(v)}${mark}`;
  }
  // Something that a function around this one has a name for.
  #outside(known) {
    if (!known.every(({ v }) => v instanceof Ref)) return null;
    const [{ v }] = known;
    const guest = this.#guests.closure(v);
    if (guest && known.every((x) => this.#guests.closure(x.v) === guest)) return guest.name;
    return this.#around(known);
  }
  // A list or object that did not exist before the call.
  #ownList(known) {
    if (!known.every(({ run, v }) => v instanceof Ref && v.id > run.newest)) return null;
    const contents = known.map(({ run, initial, v }) => {
      const cells = [...initial.cells].filter(([place]) => isHeld(place, v.id));
      return { run, id: v.id, cells: new Map(cells.map(([place, x]) => [place.slice(String(v.id).length + 1), x])) };
    });
    const isArguments = ({ run, cells }) =>
      [...cells].every(([k, x]) => (k === 'length' ? x === run.values.length - 1 : Object.is(run.values[Number(k) + 1], x))); // prettier-ignore
    if (contents.some(({ cells }) => cells.size) && contents.every(isArguments)) return '[...arguments]';
    const keys = [...new Set(contents.flatMap(({ cells }) => [...cells.keys()]))].filter((k) => k !== 'length');
    const entryAt = (key) => {
      const values = this.#starts.map(({ run }) => {
        const own = contents.find((c) => c.run === run)?.cells;
        return own?.has(key) ? own.get(key) : UNKNOWN;
      });
      const cells = this.#starts.map(({ run }) => `${contents.find((c) => c.run === run)?.id}.${key}`);
      return this.find(values, /^\d+$/.test(key) ? `a${key}` : 'a', { cells });
    };
    if (known[0].v.what !== 'Array') {
      // What the interpreter put into a new memory before the program began. Its handlers are not the program's:
      // calls of a handler were followed.
      const isOfVm = (key) => contents.every(({ cells }) => !cells.has(key) || this.#guests.isHandler(cells.get(key)));
      const entries = keys
        .filter((key) => !isOfVm(key))
        .map((key) => [/^\d+$/.test(key) ? key : JSON.stringify(key), entryAt(key)]);
      if (entries.some(([, entry]) => entry === null)) return null;
      return entries.length ? `{ ${entries.map(([key, entry]) => `${key}: ${entry}`).join(', ')} }` : '{}';
    }
    // `list.pop` is there in every list.
    const isMethod = (key, v) => v instanceof Ref && v.what === 'native' && v.about === key;
    const put = keys.filter((key) => !contents.every(({ cells }) => !cells.has(key) || isMethod(key, cells.get(key))));
    const list = put.map((_, n) => (put.includes(`${n}`) ? entryAt(`${n}`) : null));
    return list.includes(null) ? null : `[${list.join(', ')}]`;
  }
}
