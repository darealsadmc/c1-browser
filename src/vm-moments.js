// One step of a VM as its formulas see it: what every place held when it began, and which formula of the explanation
// gives what it wrote.
import { endKey, isExplained, isMet } from './explain.js';
import { evaluate, UNKNOWN } from './formula.js';
import { OTHER, Ref } from './shadow.js';

const isCell = (name) => /^\d/.test(name) || name.startsWith('global.');

export class Moments {
  constructor(lifted, explained) {
    Object.assign(this, { lifted, explained, states: lifted.states });
    this.steps = new Map(lifted.steps.map((s) => [s.n, s])); // Those with formulas
  }
  // The key in `states` of a variable in one run, and of a cell.
  keyOf(name, run) {
    if (isCell(name)) return name;
    const scope = run.scopes.get(name);
    return scope === undefined ? `${run.index}:${name}` : `${scope}${name.slice(name.lastIndexOf('.'))}`;
  }
  run(n) {
    return this.lifted.runs[this.states.step(n).run];
  }
  // For evaluate(). `written` holds what earlier parts of the same step left.
  at(n, written = new Map()) {
    const { pc, kind, run: index } = this.states.step(n);
    const run = this.lifted.runs[index];
    const get = (key) => {
      if (written.has(key)) return written.get(key);
      const id = this.states.id(key);
      const known = id === undefined ? null : this.states.value(id, n);
      return known ? known.v : UNKNOWN;
    };
    const next = this.states.next(n);
    return {
      pc,
      opcode: Number.parseInt(kind, 10),
      program: run.memory,
      next: next < 0 ? undefined : this.states.step(next).pc,
      results: [],
      read: (object, key) => {
        if (typeof object === 'string') return object.charCodeAt(key);
        return object instanceof Ref ? get(`${object.id}.${String(key)}`) : UNKNOWN;
      },
      variable: (name) => get(this.keyOf(name, run)),
      object: (name) => run.things.get(name) ?? UNKNOWN,
    };
  }

  // What a step did, part by part: [{ s, way, at, effects: [{ e, key, holder, slot }] }], or null when it has no
  // formula. The parts are the rounds of loops inside of its handler.
  parts(n) {
    const step = this.steps.get(n);
    return step ? this.#recorded(n, step) : this.#guessed(n);
  }
  #recorded(n, step) {
    const written = new Map();
    const run = this.lifted.runs[step.run];
    return step.stretches.map((s) => {
      const at = {
        ...this.at(n, new Map(written)),
        results: s.calls.map((c) => c.v),
        known: s.known,
        here: s.counter.from,
        next: step.next,
      };
      const ways = this.explained.opcodes.get(step.kind)?.blocks.get(s.at) ?? [];
      const way = ways.find(
        (w) => w.path === s.path && w.ending === endKey(s.ends) && w.split.every((c) => isMet(c, at)),
      );
      const effects = s.effects.map((e) => {
        const key = this.keyOf(e.place, run);
        return { place: e.place, key, target: e.target, f: e.f, v: e.v };
      });
      for (const e of effects) written.set(e.key, e.v);
      for (const [cell, v] of s.aside) written.set(cell, v);
      return { at, way, effects, calls: s.calls, conditions: s.conditions, next: s.next, ends: s.ends, reads: s.reads };
    });
  }
  // For a step behind those with formulas: the way of its opcode that fits what it wrote.
  #guessed(n) {
    const { kind, run: index } = this.states.step(n);
    const at = this.at(n);
    const run = this.lifted.runs[index];
    const real = new Map(this.states.ownWrites(n).map(({ id, v }) => [this.states.places[id].key, v]));
    for (const way of this.explained.opcodes.get(kind)?.blocks.get('start') ?? []) {
      if (!isExplained(way) || typeof way.ends === 'string' || !way.conditions.every((c) => isMet(c, at))) continue;
      const about = { ...at, results: [] };
      const effects = way.effects.map((e) => {
        const [object, key] = (e.target ?? []).map((f) => evaluate(f, about));
        const place = e.target ? `${object?.id}.${String(key)}` : e.place;
        const where = this.keyOf(place, run);
        // What a call gave was not kept for this step, but it is what stands where the result was put.
        const isResult = e.f[0] === 'result' && real.has(where);
        if (isResult) about.results[e.f[1]] = real.get(where);
        return { place, key: where, target: e.target, f: e.f, v: evaluate(e.f, about) };
      });
      if (!effects.every((e) => real.has(e.key) && Object.is(real.get(e.key), e.v))) continue;
      const { conditions, next, ends } = way;
      const calls = way.calls.map((c, k) => ({ ...c, v: k in about.results ? about.results[k] : OTHER }));
      return [{ at: about, way, effects, calls, conditions, next, ends, reads: new Map() }];
    }
    return null;
  }
  isExplained(n) {
    const parts = this.parts(n);
    return !!parts?.length && parts.every((p) => p.way && isExplained(p.way) && !p.way.rivals?.length);
  }
}
