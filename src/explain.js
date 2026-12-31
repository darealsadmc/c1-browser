// What each opcode of a lifted VM does: one formula for each way through its handler, kept only if it predicts every
// step that went that
// way. And a machine that runs those formulas, so that the whole explanation can be tried on the recorded run and on
// other inputs.
import { change, evaluate, text as written, UNKNOWN, walkShared } from './formula.js';
import { begins, spend, withLimit } from './limit.js';
import { Operands } from './operands.js';
import { dropPauses } from './pauses.js';
import { Ref, unnamedPlace } from './shadow.js';

const text = JSON.stringify;
const cellOf = (object, key) => {
  if (!(object instanceof Ref)) return null;
  return typeof key === 'symbol' || key instanceof Ref ? unnamedPlace(object, key) : `${object.id}.${String(key)}`;
};

// Variables of the interpreter that a stretch reads before it writes them: those that last from one instruction to
// the next, and for each
// opcode those that only carry something into a loop of its handler. What the script reads after a run lasts as well.
// All others are scratch paper.
function stateOf(shapes, runs) {
  const left = [...walkShared(runs.flatMap((run) => [...run.outputs.values()]))];
  const lasting = new Set(left.filter(([op]) => op === 'var').map(([, name]) => name));
  const local = new Map();
  const starts = new Map();
  for (const s of shapes) {
    if (!local.has(s.opcode)) local.set(s.opcode, new Set());
    if (s.at === 'start')
      starts.set(s.opcode, [...(starts.get(s.opcode) ?? []), new Set(s.effects.map((e) => e.place))]);
  }
  const take = (s, f) => {
    let more = false;
    for (const [op, name] of f ? walkShared([f]) : []) {
      if (op !== 'var') continue;
      const inside = s.at !== 'start' && starts.get(s.opcode)?.every((places) => places.has(name));
      const known = inside ? local.get(s.opcode) : lasting;
      if (!known.has(name)) more = !!known.add(name);
    }
    return more;
  };
  for (const s of shapes) {
    for (const [f] of s.conditions) take(s, f);
    for (const e of s.effects) if (e.target) [e.f, ...e.target].forEach((f) => take(s, f));
    for (const c of s.calls) take(s, c.f);
    take(s, s.next);
    take(s, s.ends?.returns);
  }
  const has = (opcode, name) => lasting.has(name) || local.get(opcode)?.has(name);
  for (let more = true; more;) {
    more = false;
    for (const s of shapes)
      for (const e of s.effects) if (!e.target && has(s.opcode, e.place) && take(s, e.f)) more = true;
  }
  return { lasting, has };
}

/** What a stretch read, as it was when the stretch began: shift() and others move what is read behind them. */
export const readFirst = ({ reads, began }) =>
  began ? [...reads].map(([place, v]) => [place, began.has(place) ? began.get(place) : v]) : [...reads];
// The state of the VM: variables of the interpreter by name, and what is in its arrays and objects.
export class Memory {
  variables = new Map();
  cells = new Map();
  constructor(things) {
    this.things = things;
  }
  // For evaluate().
  at(step) {
    return {
      read: (object, key) => this.read(object, key),
      variable: (name) => (this.variables.has(name) ? this.variables.get(name) : UNKNOWN),
      object: (name) => this.things.get(name) ?? UNKNOWN,
      results: [],
      ...step,
    };
  }
  read(object, key) {
    if (typeof object === 'string') return object.charCodeAt(key);
    const cell = cellOf(object, key);
    return this.cells.has(cell) ? this.cells.get(cell) : UNKNOWN;
  }
  set(place, v, isCell) {
    (isCell ? this.cells : this.variables).set(place, v);
  }
  copy() {
    const other = new Memory(this.things);
    [other.variables, other.cells] = [new Map(this.variables), new Map(this.cells)];
    return other;
  }
  // What the recorded run found. `first`: only in places that nothing is known of. Otherwise what is known gives way,
  // since functions
  // that the VM calls can change its memory too.
  found(reads, { first = false } = {}) {
    for (const [place, v] of reads) {
      if (!place) continue;
      const map = /^\d/.test(place) || place.startsWith('global.') ? this.cells : this.variables;
      if (!first || !map.has(place)) map.set(place, v);
    }
  }
}

// What a formula says will be written: [[place, value, is it a cell]], or null if something in it cannot be worked
// out.
function writesOf(shape, at, inParts = false) {
  const out = [];
  for (const e of shape.effects) {
    const v = evaluate(e.f, at);
    if (v === UNKNOWN && !inParts) return null;
    if (!e.target) {
      out.push([e.place, v, false]);
      continue;
    }
    const [object, key] = e.target.map((f) => evaluate(f, at));
    if (object === UNKNOWN || key === UNKNOWN) {
      if (!inParts) return null;
      out.push([UNKNOWN, v, true]);
      continue;
    }
    out.push([cellOf(object, key), v, true]);
  }
  return out;
}

// { opcodes, state, steps, explained }: `opcodes` maps a number to { opcode, count, blocks, size, explained },
// `blocks` the beginning of a
// stretch to its ways: { conditions, effects, calls, next, ends, count, proven, open }.
export function explain(lifted) {
  begins('formulas');
  return withLimit(
    () => 'the meaning of the opcodes',
    () => explained(lifted),
  );
}
function explained(lifted) {
  // Every shape a stretch had, once.
  const shapes = new Map();
  for (const step of lifted.steps) {
    for (const s of step.stretches) {
      spend(EACH);
      const key = text([
        step.kind,
        s.at,
        s.conditions,
        s.effects.map((e) => [e.target ? e.target : e.place, e.f]),
        s.calls.map((c) => c.f),
        s.next,
        s.here,
        s.ends,
      ]);
      let shape = shapes.get(key);
      if (!shape)
        shapes.set(
          key,
          (shape = {
            opcode: step.kind,
            at: s.at,
            path: s.path,
            conditions: s.conditions,
            effects: s.effects,
            calls: s.calls,
            next: s.next,
            ends: s.ends,
            here: s.here,
            count: 0,
          }),
        );
      shape.count++;
      s.shape = shape;
    }
  }
  const state = stateOf([...shapes.values()], lifted.runs);
  for (const shape of shapes.values()) shape.effects = shape.effects.filter(isKept(state, shape.opcode));
  const ways = settle(lifted, state);
  const opcodes = new Map();
  for (const way of ways.values()) {
    if (!opcodes.has(way.opcode))
      opcodes.set(way.opcode, { opcode: way.opcode, count: 0, blocks: new Map(), explained: true });
    const op = opcodes.get(way.opcode);
    if (!op.blocks.has(way.at)) op.blocks.set(way.at, []);
    const [best] = [...way.candidates].sort((a, b) => a[1] - b[1] || b[0].count - a[0].count);
    const shape = best?.[0] ?? NOTHING;
    const { effects, calls, next, ends, here } = shape;
    // `open`: how many steps held something that cannot be predicted, such as what the browser answered.
    op.blocks.get(way.at).push({
      path: way.path,
      shape,
      conditions: [...shape.conditions, ...way.split],
      split: way.split,
      assumes: assumptions(way, shape),
      ending: way.ending,
      effects: effects.filter((e) => !leaves(e)),
      calls,
      next,
      ends,
      here,
      count: way.count,
      proven: !!best,
      open: best?.[1] ?? way.count,
    });
    if (best?.[1] !== 0 || isOpen(shape)) op.explained = false;
  }
  for (const step of lifted.steps) opcodes.get(step.kind).count++;
  const known = [...opcodes.values()].filter((o) => o.explained);
  if (lifted.dispatch.isPausing) dropPauses(opcodes, lifted.runs);
  for (const o of opcodes.values()) for (const list of o.blocks.values()) tellFilled(list);
  dropGuards(opcodes);
  const all = [...opcodes.values()].flatMap((o) => [...o.blocks.values()].flat());
  const operands = new Operands(all, state.lasting, variedPlaces(lifted), lifted);
  // "Where it goes next" has a name of its own only for the key. Everywhere else the formula for it says more.
  const asked = new Map(); // Way -> the questions that ways of the same handler ask without going on
  for (const o of opcodes.values()) {
    for (const ways of o.blocks.values()) {
      const last = ways.filter((w) => !w.next).flatMap((w) => w.conditions.map(([f]) => JSON.stringify(f)));
      for (const w of ways) asked.set(w, new Set(w.next ? last : []));
    }
  }
  for (const w of all) {
    const spell = (f) => (w.next ? change(f, (g) => (g[0] === 'to' ? w.next : g)) : f);
    // What an instruction asks about the place it goes to is said by the program, unless another way ends there: then
    // an address in the memory of the VM decides it, such as the one that the first function would go back to.
    const isAsked = (f) => asked.get(w).has(JSON.stringify(f));
    w.conditions = w.conditions.map(([f, answer]) => [operands.is(f) && !isAsked(spell(f)) ? f : spell(f), answer]);
    w.effects = w.effects.map((e) => (operands.isKey(e) ? e : { ...e, target: e.target?.map(spell), f: spell(e.f) }));
  }
  return {
    opcodes,
    operands,
    state: state.lasting,
    has: state.has, // Whether a variable outlives a stretch of an opcode
    score: {
      opcodes: opcodes.size,
      explained: known.length,
      steps: lifted.steps.length,
      stepsExplained: known.reduce((n, o) => n + o.count, 0),
    },
  };
}

// `r[a] = r[b].pop()` goes two ways, and only the one for an empty list says what it is for. Any other that takes
// something off the same list is for one with entries: without that it would be taken for both.
function tellFilled(ways) {
  const text = JSON.stringify;
  const lengths = ways.flatMap((w) => w.conditions).filter(([f, answer]) => !answer && f[0] === 'cell' && f[2][1] === 'length'); // prettier-ignore
  for (const [length] of lengths) {
    const isShorter = ({ target, f }) =>
      target &&
      text(['cell', ...target]) === text(length) &&
      f[0] === '+' &&
      text(f[1]) === text(length) &&
      f[2][1] < 0;
    for (const w of ways)
      if (w.effects.some(isShorter) && !w.conditions.some(([f]) => text(f) === text(length)))
        w.conditions = [...w.conditions, [length, true]];
  }
}

// Places in memory that an instruction wrote to at an address that it calculated.
function variedPlaces({ steps }) {
  const places = new Set();
  for (const { stretches } of steps)
    for (const { effects } of stretches)
      for (const e of effects) if (e.target && e.target[1][0] !== 'num') places.add(e.place);
  return places;
}

// Whether a formula of a way leaves out where a value came from, so that it cannot be written as code.
export const isExplained = (w) => w.proven && !isOpen(w);
const isOpen = (w) =>
  [w.next, w.ends?.returns, ...w.calls.map((c) => c.f), ...w.effects.flatMap((e) => [e.f, ...(e.target ?? [])])]
    .filter(Boolean)
    .some((f) => [...walkShared([f])].some(([op, what]) => op === 'given' || (op === 'fresh' && what === 'unknown')));
const EACH = 20; // About how many values are made for a stretch
const NOTHING = { conditions: [], effects: [], calls: [], next: null, ends: null, here: null };
export const endKey = (ends) => (ends && typeof ends === 'object' ? 'end' : ends);

// Sorts the stretches into ways, and finds the shapes that predict every step of their way. Shapes that went the same
// way through the same handler are candidates for one another.
function settle(lifted, state) {
  const ways = new Map();
  const keyOf = (w) => text([w.opcode, w.at, w.path, w.ending, w.split]);
  const wayOf = (step, s, split) => {
    const key = keyOf({ opcode: step.kind, at: s.at, path: s.path, ending: endKey(s.ends), split });
    if (!ways.has(key))
      ways.set(key, {
        opcode: step.kind,
        at: s.at,
        path: s.path,
        split,
        ending: endKey(s.ends),
        count: 0,
        aliases: new Map(),
        candidates: new Map(),
      });
    const way = ways.get(key);
    way.count++;
    way.candidates.set(s.shape, 0);
    for (const [f, answer, isOver, isRead] of s.aliases) {
      const k = text(f);
      if (!way.aliases.has(k)) way.aliases.set(k, { f, answers: new Set() });
      way.aliases.get(k).answers.add(answer);
      if (isOver) way.aliases.get(k).isOver = true;
      if (isRead) way.aliases.get(k).isRead = true;
    }
    return way;
  };
  for (const step of lifted.steps) for (const s of step.stretches) s.way = wayOf(step, s, []);
  predictAll(lifted, state, () => true);
  // Where nothing predicts every step, it can matter whether two operands name the same place: then these are two ways.
  const isOpen = (w) => ![...w.candidates.values()].includes(0);
  const failed = new Set([...ways].filter(([, w]) => isOpen(w) && doubts(w).length).map(([key]) => key));
  if (!failed.size) return ways;
  const again = new Map([...failed].map((key) => [ways.get(key), doubts(ways.get(key))]));
  const parts = new Map([...again.keys()].map((way) => [way, new Set()]));
  for (const key of failed) ways.delete(key);
  for (const step of lifted.steps) {
    for (const s of step.stretches) {
      if (!again.has(s.way)) continue;
      const doubted = again.get(s.way);
      const answers = new Map(s.aliases.map(([f, answer]) => [text(f), answer]));
      const split = doubted.filter(({ f }) => answers.has(text(f))).map(({ f }) => [f, answers.get(text(f))]);
      const whole = s.way;
      s.way = wayOf(step, s, split);
      s.whole = whole;
      parts.get(whole).add(s.way);
    }
  }
  predictAll(lifted, state, (s) => s.whole);
  // One that a formula fits, but for what nobody can tell, is only taken apart if that explains all of it.
  const back = new Set([...parts].filter(([way, all]) => way.candidates.size && [...all].some(isOpen)).map(([w]) => w));
  for (const [key, w] of ways) if ([...back].some((way) => parts.get(way).has(w))) ways.delete(key);
  for (const way of back) ways.set(keyOf(way), way);
  for (const step of lifted.steps) for (const s of step.stretches) if (back.has(s.whole)) s.way = s.whole;
  return ways;
}
const doubts = (way) => [...way.aliases.values()].filter(({ answers }) => answers.size > 1);
// Whether operands named the same place was the same in all steps of the way, so nobody saw what happens otherwise.
function assumptions(way, shape) {
  const formulas = [
    ...shape.conditions.map(([f]) => f),
    ...shape.effects.flatMap((e) => [e.f, ...(e.target ?? [])]),
    ...shape.calls.map((c) => c.f),
    ...[shape.next, shape.ends?.returns].filter(Boolean),
  ];
  const keys = new Set([...walkShared(formulas)].flatMap((g) => (g[0] === 'cell' ? [text(g[2])] : [])));
  return [...way.aliases.values()]
    .filter(
      ({ f, answers, isOver, isRead }) =>
        answers.size === 1 && (isOver || answers.has(true) || (isRead && keys.has(text(f[1])))),
    )
    .map(({ f: [, ...places], answers: [answer] }) =>
      // 7 and the text '7' name one place. So "not the same" is only taken for true if they are not even alike.
      [[answer ? '===' : '==', ...places], answer],
    );
}

// One pass over the run, in which each candidate has to predict every step of its way.
function predictAll(lifted, state, isAsked) {
  const memories = lifted.runs.map((r) => new Memory(r.things));
  for (const step of lifted.steps) {
    const memory = memories[step.run];
    for (const s of step.stretches) {
      memory.found(s.reads);
      if (isAsked(s)) {
        const now = momentOf(lifted, step, s, memory, state);
        for (const shape of s.way.candidates.keys()) {
          const verdict = predicts(shape, now, s, step);
          if (verdict === false) s.way.candidates.delete(shape);
          else if (verdict === null) s.way.candidates.set(shape, s.way.candidates.get(shape) + 1);
        }
      }
      after(lifted, step, s, memory, state);
    }
  }
}
export function isMet([f, answer], at) {
  const v = evaluate(f, at);
  return v !== UNKNOWN && (v instanceof Ref || !!v) === answer;
}
const isKept = (state, opcode) => (e) => e.target || state.has(opcode, e.place);
// What a formula needs to know at one stretch, and what that stretch really wrote.
export function momentOf(lifted, step, s, memory, state) {
  return {
    real: new Map(s.effects.filter(isKept(state, step.kind)).map((e) => [e.place, e.v])),
    at: memory.at({
      pc: step.pc,
      opcode: step.opcode,
      program: lifted.runs[step.run].memory,
      results: s.calls.map((c) => c.v),
      known: s.known,
      here: s.counter.from,
      threw: s.conditions.some(([f]) => f[0] === 'threw'),
    }),
  };
}
export function after(lifted, step, s, memory, state) {
  for (const e of s.effects.filter(isKept(state, step.kind))) memory.set(e.place, e.v, !!e.target);
  for (const [cell, v] of s.aside) memory.set(cell, v, !cell.startsWith('c'));
  const { pc } = lifted.runs[step.run];
  if (pc) memory.variables.delete(pc);
}

// What it was before: push and pop in one handler leave the length alone, unless the list was too short for that.
// An entry that is written with itself is no such thing: `list[2] = list[2]` makes a short list longer.
const leaves = (e) => {
  if (e.low || (e.target && e.target[1][1] !== 'length')) return false;
  return text(e.f) === text(e.target ? ['cell', ...e.target] : ['var', e.place]);
};

// true, false, or null when something in it cannot be worked out.
export function predicts(shape, { at: before, real }, s, step) {
  const at = { ...before, next: step.next };
  for (const [f, answer] of shape.conditions) {
    const v = evaluate(f, at);
    if (v === UNKNOWN) return null;
    if ((v instanceof Ref ? true : !!v) !== answer) return false;
  }
  if (shape.next && step.next !== undefined) {
    const v = evaluate(shape.next, at);
    if (v !== UNKNOWN && v !== step.next) return false;
  }
  // The recording says what a read behind a call gave, and the formula which entry that was.
  for (const [n, { f }] of shape.calls.entries()) {
    const call = s.calls[n];
    const key = f[0] === 'cell' && !call?.isTried ? evaluate(f[2], at) : UNKNOWN;
    if (key !== UNKNOWN && !Object.is(key, call?.key)) return false;
  }
  if (shape.here && evaluate(shape.here, at) !== s.counter.to) return false;
  const writes = writesOf(shape, at, true);
  const said = new Map(writes.filter(([place]) => place !== UNKNOWN));
  const lost = writes.filter(([place]) => place === UNKNOWN).length; // Written to a place that is not known
  if (said.size > real.size || said.size + lost < real.size) return false;
  let isOpen = lost > 0;
  for (const [place, v] of said) {
    if (!real.has(place)) return false;
    if (v === UNKNOWN) isOpen = true;
    // What was written to an unknown place later may have been this one.
    else if (!Object.is(real.get(place), v) && !lost) return false;
  }
  return isOpen ? null : true;
}

// "Go on while running" is asked in every step and belongs to the loop around the handlers, not to them.
function dropGuards(opcodes) {
  const all = [...opcodes.values()].flatMap((o) => [...o.blocks.values()].flat());
  const lasting = all.filter((w) => w.next && w.proven);
  const [first] = lasting;
  const guards = (first?.conditions ?? [])
    .filter((c) => lasting.every((w) => w.conditions.some((d) => text(c) === text(d))))
    // The end of a loop that every instruction reads its opcode in tells that way from the next round.
    .filter((c) => !all.some((w) => w.conditions.some((d) => d[1] !== c[1] && text(c[0]) === text(d[0]))))
    .map(text);
  if (lasting.length < 2) return;
  for (const o of opcodes.values())
    for (const ways of o.blocks.values())
      for (const w of ways) w.conditions = w.conditions.filter((c) => !guards.includes(text(c)));
}

// A condition with its answer, as text.
export function spoken([f, answer]) {
  if (answer) return written(f);
  const opposite = { '===': '!==', '==': '!=' }[f[0]];
  return opposite ? written([opposite, f[1], f[2]]) : written(['!', f]);
}

// Runs the formulas instead of the VM. It begins with what the recorded run found; `memory` may be changed before
// run().
export class Machine {
  constructor(lifted, explained, index = 0) {
    this.run_ = lifted.runs[index];
    this.opcodes = explained.opcodes;
    this.memory = new Memory(this.run_.things);
    const steps = lifted.steps.filter((s) => s.run === index);
    this.pc = steps[0].pc;
    // The number of an instruction is read off the program the way the run did it.
    this.opcodeAt = new Map();
    const written = new Set();
    for (const step of steps) {
      if (!this.opcodeAt.has(step.pc)) this.opcodeAt.set(step.pc, step);
      for (const s of step.stretches) {
        this.memory.found(
          readFirst(s).filter(([place]) => !written.has(place)),
          { first: true },
        );
        for (const e of s.effects) written.add(e.place);
      }
    }
  }
  // { returns, steps, pc } or { stopped: why, ... }
  run(most = 1e6) {
    for (let steps = 0; steps < most; steps++) {
      const { opcode, kind } = this.opcodeAt.get(this.pc) ?? {};
      const stop = (stopped) => ({ stopped, steps, pc: this.pc });
      if (opcode === undefined) return stop('nothing ran at this address');
      let at = 'start';
      let here;
      for (;;) {
        const now = this.memory.at({ pc: this.pc, opcode, program: this.run_.memory, here });
        const ways = this.opcodes.get(kind).blocks.get(at) ?? [];
        const holds = (condition) => isMet(condition, now);
        const way = ways.find((w) => w.conditions.every(holds));
        if (!way) return stop(`opcode ${opcode} never went this way`);
        const other = way.assumes.find((a) => !holds(a));
        if (other) return stop(`opcode ${opcode} was never seen without ${spoken(other)}`);
        const next = way.next && evaluate(way.next, now);
        const returns = way.ends?.returns && evaluate(way.ends.returns, now);
        const writes = writesOf(way, { ...now, next });
        if (!writes || next === UNKNOWN || returns === UNKNOWN)
          return stop(`opcode ${opcode} needs something that was not recorded`);
        for (const [place, v, isCell] of writes) this.memory.set(place, v, isCell);
        if (way.ends?.returns) return { returns: evaluate(way.ends.returns, now), steps: steps + 1, pc: this.pc };
        if (way.next) {
          this.pc = next;
          break;
        }
        if (!way.ends) return stop('the recording ends here');
        at = way.ends;
        here = way.here ? evaluate(way.here, now) : undefined;
      }
    }
    return { stopped: 'too long', steps: most, pc: this.pc };
  }
}
