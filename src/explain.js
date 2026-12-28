// What each opcode of a lifted VM does: one formula for each way through its handler, kept only if it predicts every
// step that went that
// way. And a machine that runs those formulas, so that the whole explanation can be tried on the recorded run and on
// other inputs.
import { change, evaluate, UNKNOWN, walk } from './formula.js';
import { Operands } from './operands.js';
import { Ref } from './shadow.js';

const text = JSON.stringify;
const cellOf = (object, key) => (object instanceof Ref ? `${object.id}.${String(key)}` : null);

// Variables of the interpreter that a stretch reads before it writes them: those that last from one instruction to
// the next, and for each
// opcode those that only carry something into a loop of its handler. All others are scratch paper.
function stateOf(shapes) {
  const lasting = new Set();
  const local = new Map();
  const starts = new Map();
  for (const s of shapes) {
    if (!local.has(s.opcode)) local.set(s.opcode, new Set());
    if (s.at === 'start')
      starts.set(s.opcode, [...(starts.get(s.opcode) ?? []), new Set(s.effects.map((e) => e.place))]);
  }
  const take = (s, f) => {
    let more = false;
    for (const [op, name] of f ? walk(f) : []) {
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
function writesOf(shape, at) {
  const out = [];
  for (const e of shape.effects) {
    const v = evaluate(e.f, at);
    if (v === UNKNOWN) return null;
    if (!e.target) {
      out.push([e.place, v, false]);
      continue;
    }
    const [object, key] = e.target.map((f) => evaluate(f, at));
    if (object === UNKNOWN || key === UNKNOWN) return null;
    out.push([cellOf(object, key), v, true]);
  }
  return out;
}

// { opcodes, state, steps, explained }: `opcodes` maps a number to { opcode, count, blocks, size, explained },
// `blocks` the beginning of a
// stretch to its ways: { conditions, effects, calls, next, ends, count, proven, open }.
export function explain(lifted) {
  // Every shape a stretch had, once.
  const shapes = new Map();
  for (const step of lifted.steps) {
    for (const s of step.stretches) {
      const key = text([
        step.opcode,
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
            opcode: step.opcode,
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
  const state = stateOf([...shapes.values()]);
  const kept = (opcode) => (e) => e.target || state.has(opcode, e.place);
  for (const shape of shapes.values()) shape.effects = shape.effects.filter(kept(shape.opcode));

  // Shapes that went the same way through the same handler are candidates for one another.
  const ways = new Map();
  for (const step of lifted.steps) {
    for (const s of step.stretches) {
      const key = text([step.opcode, s.at, s.path, s.ends && typeof s.ends === 'object' ? 'end' : s.ends]);
      if (!ways.has(key))
        ways.set(key, { opcode: step.opcode, at: s.at, path: s.path, count: 0, open: 0, candidates: new Map() });
      const way = ways.get(key);
      way.count++;
      if (!way.candidates.has(s.shape)) way.candidates.set(s.shape, 0);
      s.way = way;
    }
  }
  // One pass over the run, in which each candidate has to predict every step of its way.
  let memory = null;
  let run = -1;
  for (const step of lifted.steps) {
    if (step.run !== run) memory = new Memory(lifted.runs[(run = step.run)].things);
    for (const s of step.stretches) {
      memory.found(s.reads);
      const real = new Map(s.effects.filter(kept(step.opcode)).map((e) => [e.place, e.v]));
      const at = memory.at({
        pc: step.pc,
        opcode: step.opcode,
        program: lifted.runs[run].memory,
        results: s.calls.map((c) => c.v),
        known: s.known,
        here: s.counter.from,
        threw: s.conditions.some(([f]) => f[0] === 'threw'),
      });
      for (const shape of s.way.candidates.keys()) {
        const verdict = predicts(shape, at, s, real, step);
        if (verdict === false) s.way.candidates.delete(shape);
        else if (verdict === null) s.way.candidates.set(shape, s.way.candidates.get(shape) + 1);
      }
      for (const e of s.effects) if (kept(step.opcode)(e)) memory.set(e.place, e.v, !!e.target);
      for (const [cell, v] of s.aside) memory.set(cell, v, !cell.startsWith('c'));
      const { pc } = lifted.runs[run];
      if (pc) memory.variables.delete(pc);
    }
  }
  const opcodes = new Map();
  for (const way of ways.values()) {
    if (!opcodes.has(way.opcode))
      opcodes.set(way.opcode, { opcode: way.opcode, count: 0, blocks: new Map(), explained: true });
    const op = opcodes.get(way.opcode);
    if (!op.blocks.has(way.at)) op.blocks.set(way.at, []);
    const [best] = [...way.candidates].sort((a, b) => a[1] - b[1] || b[0].count - a[0].count);
    const { conditions, effects, calls, next, ends, here } = best?.[0] ?? {
      conditions: [],
      effects: [],
      calls: [],
      next: null,
      ends: null,
      here: null,
    };
    // `open`: how many steps held something that cannot be predicted, such as what the browser answered.
    op.blocks.get(way.at).push({
      path: way.path,
      conditions,
      effects: effects.filter((e) => !leaves(e)),
      calls,
      next,
      ends,
      here,
      count: way.count,
      proven: !!best,
      open: best?.[1] ?? way.count,
    });
    if (!best || best[1]) op.explained = false;
  }
  for (const step of lifted.steps) opcodes.get(step.opcode).count++;
  const explained = [...opcodes.values()].filter((o) => o.explained);
  dropGuards(opcodes);
  const all = [...opcodes.values()].flatMap((o) => [...o.blocks.values()].flat());
  const operands = new Operands(all, state.lasting);
  // "Where it goes next" has a name of its own only for the key. Everywhere else the formula for it says more.
  for (const w of all) {
    const spell = (f) => (w.next ? change(f, (g) => (g[0] === 'to' ? w.next : g)) : f);
    w.conditions = w.conditions.map(([f, answer]) => [operands.is(f) ? f : spell(f), answer]);
    w.effects = w.effects.map((e) =>
      operands.keys.has(e.place) ? e : { ...e, target: e.target?.map(spell), f: spell(e.f) },
    );
  }
  return {
    opcodes,
    operands,
    state: state.lasting,
    score: {
      opcodes: opcodes.size,
      explained: explained.length,
      steps: lifted.steps.length,
      stepsExplained: explained.reduce((n, o) => n + o.count, 0),
    },
  };
}

// What it was before: push and pop in one handler leave the length alone.
const leaves = (e) => text(e.f) === text(e.target ? ['cell', ...e.target] : ['var', e.place]);

function predicts(shape, at, s, real, step) {
  at = { ...at, next: step.next };
  for (const [f, answer] of shape.conditions) {
    const v = evaluate(f, at);
    if (v === UNKNOWN) return null;
    if ((v instanceof Ref ? true : !!v) !== answer) return false;
  }
  if (shape.next && step.next !== undefined) {
    const v = evaluate(shape.next, at);
    if (v !== UNKNOWN && v !== step.next) return false;
  }
  if (shape.here && evaluate(shape.here, at) !== s.counter.to) return false;
  const writes = writesOf(shape, at);
  if (!writes) return null;
  const said = new Map(writes);
  if (said.size !== real.size) return false;
  for (const [place, v] of said) if (!real.has(place) || !Object.is(real.get(place), v)) return false;
  return true;
}

// "Go on while running" is asked in every step and belongs to the loop around the handlers, not to them.
function dropGuards(opcodes) {
  const lasting = [...opcodes.values()].flatMap((o) => [...o.blocks.values()].flat()).filter((w) => w.next && w.proven);
  const [first] = lasting;
  const guards = (first?.conditions ?? [])
    .filter((c) => lasting.every((w) => w.conditions.some((d) => text(c) === text(d))))
    .map(text);
  if (lasting.length < 2) return;
  for (const o of opcodes.values())
    for (const ways of o.blocks.values())
      for (const w of ways) w.conditions = w.conditions.filter((c) => !guards.includes(text(c)));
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
      if (!this.opcodeAt.has(step.pc)) this.opcodeAt.set(step.pc, step.opcode);
      for (const s of step.stretches) {
        this.memory.found(
          [...s.reads].filter(([place]) => !written.has(place)),
          { first: true },
        );
        for (const e of s.effects) written.add(e.place);
      }
    }
  }
  // { returns, steps, pc } or { stopped: why, ... }
  run(most = 1e6) {
    for (let steps = 0; steps < most; steps++) {
      const opcode = this.opcodeAt.get(this.pc);
      const stop = (stopped) => ({ stopped, steps, pc: this.pc });
      if (opcode === undefined) return stop('nothing ran at this address');
      let at = 'start';
      let here;
      for (;;) {
        const now = this.memory.at({ pc: this.pc, opcode, program: this.run_.memory, here });
        const ways = this.opcodes.get(opcode).blocks.get(at) ?? [];
        const way = ways.find((w) =>
          w.conditions.every(([f, answer]) => {
            const v = evaluate(f, now);
            return v !== UNKNOWN && (v instanceof Ref || !!v) === answer;
          }),
        );
        if (!way) return stop(`opcode ${opcode} never went this way`);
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
