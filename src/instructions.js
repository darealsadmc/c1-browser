// The instructions of a VM: what each address of its program held and did in all runs that began at one place.
import { alwaysSays, areSame, askPlace, isOnePlace } from './always.js';
import { keptAddress, timesOf } from './counted-from.js';
import { HandlerStates } from './handler-state.js';
import { endKey, isExplained, Memory, readFirst } from './explain.js';
import { change, evaluate, same, text, UNKNOWN, walk } from './formula.js';
import { fold, isNum, num } from './flow.js';
import { isEntry } from './operands.js';
import { levelOf } from './scope-copies.js';
import { isCode, Ref } from './shadow.js';
import { isLookedAt, PERHAPS, SAME_PLACE, unroll, withKnown } from './unroll.js';
import { WrittenOperands } from './written-operands.js';

const str = JSON.stringify;
const COMPARES = new Set(['<', '>', '<=', '>=', '==', '===', '!']);
export const placeOf = (e) => (e.target ? ['cell', ...e.target] : ['var', e.place]);

// What one run found when it began, and which places were written until it ended, also by runs inside it.
export function beginningOf(run, inTime) {
  const initial = new Memory(run.things);
  const written = new Set();
  const byOthers = new Set(); // What functions between two runs wrote
  const met = new Set(); // Objects that were there and that an instruction came by
  const all = inTime(run).flatMap((step) => step.stretches.map((x) => ({ ...x, step, own: step.run === run.index })));
  const asks = all.some((s) => s.own && s.conditions.some(([f, answer]) => answer && askedFor(f)));
  const now = asks && new Memory(run.things);
  for (const s of all) {
    // What is read before anything wrote it was there from the beginning.
    const found = readFirst(s).filter(([place]) => !written.has(place));
    // Also what only a run inside it reads, in an object that was there. V8 counts objects when it meets them, so one
    // that lies in such an object can have a higher number.
    const there = found.filter(([place, v]) => {
      const isThere = !byOthers.has(place) && (parseInt(place, 10) <= run.before || met.has(parseInt(place, 10)));
      if (isThere && v instanceof Ref) met.add(v.id);
      return isThere;
    });
    initial.found(s.own ? found : there, { first: true });
    for (const [place] of s.aside) byOthers.add(place);
    if (now) {
      if (s.own) now.found(s.reads);
      const at = now.at({ pc: s.step.pc, opcode: s.step.opcode, program: run.memory });
      for (const place of s.own ? foundIn(s, at) : [])
        if (!written.has(place) && !initial.cells.has(place)) initial.cells.set(place, undefined);
      for (const e of s.effects) if (s.own || e.target) now.set(e.place, e.v, !!e.target);
    }
    for (const e of s.effects) if (s.own || e.target) written.add(e.place);
  }
  withoutGrown(initial, all);
  return { run, initial, written };
}
// Behind the length that a list began with nothing can have been. unshift() and splice() moved it there, and what was
// read there later is no part of the beginning. Only for lists that a built-in function got as a whole.
function withoutGrown({ cells }, stretches) {
  const given = new Set(
    stretches.flatMap(({ began }) => [...(began?.keys() ?? [])].map((place) => place.split('.')[0])),
  );
  // Object -> how long it was when one of those functions got it, or when the script itself asked before that. With a
  // push() in front of such a function only the second is known.
  const lengths = new Map();
  for (const { began, reads } of given.size ? stretches : [])
    for (const [place, v] of [...(began ?? []), ...reads]) {
      if (typeof v !== 'number' || !place?.endsWith('.length')) continue; // Some reads name no place
      const [id] = place.split('.');
      if (given.has(id) && !lengths.has(id)) lengths.set(id, v);
    }
  for (const [place, v] of lengths.size ? cells : []) {
    const [id, key] = place.split('.');
    if (v !== undefined && /^\d+$/.test(key) && Number(key) >= lengths.get(id)) cells.delete(place);
  }
}
// The object and the key of a question whether something is there, or null.
function askedFor(f) {
  if (f[0] === 'in') return [f[2], f[1]];
  if (f[0] !== 'call') return null;
  return { hasOwn: [f[3], f[4]], hasOwnProperty: [f[2], f[3]] }[f[1]] ?? null;
}
// Places that a stretch was told are there. Nobody has to have read them: a variable can be written first.
function foundIn({ conditions }, at) {
  return conditions.flatMap(([f, answer]) => {
    const [object, key] = ((answer && askedFor(f)) || []).map((g) => g && evaluate(g, at));
    const isPlace = object instanceof Ref && object.what === 'object' && ['string', 'number'].includes(typeof key);
    return isPlace && !(key in {}) ? [`${object.id}.${key}`] : [];
  });
}
// Whether two places of one list were the same was the same each time in some ways, and the formulas are only right for
// that answer. So it is a condition of the way like any other.
const asRecorded = (w) => {
  const split = new Set(w.split.map(([f]) => str(f)));
  const conditions = w.conditions.map(([f, answer]) => (split.has(str(f)) ? [f, answer, SAME_PLACE] : [f, answer]));
  return { ...w, conditions: [...conditions, ...w.assumes.map((c) => [...c, SAME_PLACE])] };
};

// Whether all loops of a handler begin and end at one place of the program, whichever way it goes. One that reads
// operands can take more of them for another input than it did in the recording.
function isStaying(blocks) {
  const goesOn = [...blocks].flatMap(([at, ways]) =>
    ways.filter((w) => typeof w.ends === 'string').map((w) => [at, w]),
  );
  const begins = new Set(goesOn.filter(([at]) => at === 'start').map(([, { here }]) => str(here)));
  const loops = goesOn.filter(([at]) => at !== 'start');
  return begins.size === 1 && loops.every(([, { here }]) => here?.[0] === 'here' && here[1] === 0);
}

// Goes through runs that began at one address and gives what each address held and did: Map id -> instruction. An
// address gets one entry for each version, if its code was changed between two visits.
// `guests` knows which functions of the program were made or called where, see src/guests.js.
export function instructionsOf(lifted, explained, runs, guests) {
  const starts = runs.map((run) => beginningOf(run, guests.inTime));
  const [{ run, initial }] = starts;
  const found = new Map();
  const versions = new Map();
  const written = new Set(starts.flatMap((s) => [...s.written]));
  const pointers = pointersOf(explained);
  const ways = new Numbers();
  const visits = []; // One for each step: { node, way, step, id }
  const unexplained = new Set(); // Ids of the instructions that no formula explains
  const fixed = new Fixed(starts, written, lifted);
  const blocksOf = new Map(
    [...explained.opcodes].map(([opcode, { blocks }]) => [
      opcode,
      new Map([...blocks].map(([at, ways]) => [at, ways.map((w) => withPlaces(at, fixed.way(asRecorded(w))))])),
    ]),
  );
  const keys = explained.operands.nameKeys((f) => fixed.formula(f));
  const bytes = new Map(); // Address -> what was read there, UNKNOWN if that changed
  const wanted = new Map([...blocksOf].map(([opcode, blocks]) => [opcode, operandsOf({ blocks }, explained.operands)]));
  const live = new WrittenOperands(lifted, blocksOf, starts);
  const memories = new Map(starts.map((s) => [s.run.index, s.initial.copy()]));
  const handlers = HandlerStates.of(lifted.steps);
  const states = handlers.isFixed ? null : handlers.walk();
  for (const step of lifted.steps) {
    const held = states?.next().value;
    const memory = memories.get(step.run);
    if (!memory) continue;
    memory.found(step.stretches[0].reads);
    const known = knownIn(step);
    const own = lifted.runs[step.run]; // Its list can be another one with the same program
    const here = memory.at({ pc: step.pc, opcode: step.opcode, program: own.memory, known });
    live.look(step.kind, here);
    const isLive = (f) => live.has(f, step.kind, step.pc);
    const operands = new Map(wanted.get(step.kind).map((f) => [str(f), isLive(f) ? UNKNOWN : evaluate(f, here)]));
    const key = new Map(keys.map((f) => [str(f), evaluate(f, here)])); // What the key was before this instruction
    const code = str([step.kind, ...[...operands.values()].map(String)]);
    // The same instruction, but what comes behind it means something else.
    const leads = held ? handlers.at(step.run, step.pc).map((place) => held.get(place)) : [];
    const state = leads.length ? `${code} ${leads}` : code;
    if (!versions.has(step.pc)) versions.set(step.pc, []);
    const those = versions.get(step.pc);
    if (!those.includes(state)) those.push(state);
    const version = those.indexOf(state);
    const id = `${step.pc}${version ? `'${version}` : ''}`;
    let visit;
    const path = [];
    for (const s of step.stretches) {
      memory.found(s.reads);
      const now = memory.at({ pc: step.pc, opcode: step.opcode, program: own.memory });
      const node = s.at === 'start' ? id : `${id}@${s.at}`;
      if (!found.has(node)) {
        found.set(node, {
          id: node, base: id, pc: step.pc, at: s.at, opcode: step.opcode, kind: step.kind, operands, count: 0,
          ways: blocksOf.get(step.kind).get(s.at), bytes: new Map(),
          makes: guests.madeAt(run, step.pc), runs: guests.calledAt(run, step.pc),
          seen: new Set(), next: new Map(), pointers: new Map(pointers.map((p) => [p, new Set()])),
          // What untried-ways.js compares
          holds: new Map(), handlers: null,
          leads: handlers.at(step.run, step.pc, true), several: handlers.at(step.run, step.pc),
        }); // prettier-ignore
      }
      const n = found.get(node);
      n.count++;
      if (held) {
        n.handlers ??= new Map(held);
        for (const [place, handler] of held) if (n.handlers.get(place) !== handler) n.handlers.set(place, UNKNOWN);
      }
      n.key ??= key;
      if (n.key !== key) for (const [f, v] of key) if (!Object.is(n.key.get(f), v)) n.key.set(f, UNKNOWN);
      for (const [place, v] of s.reads) {
        if (!place?.startsWith(`${own.program}.`)) continue;
        const read = found.get(id).bytes;
        const address = Number(place.slice(String(own.program).length + 1));
        if (!read.has(address)) read.set(address, v);
        bytes.set(address, bytes.has(address) && !Object.is(bytes.get(address), v) ? UNKNOWN : v);
      }
      if (s.at !== 'start') {
        const { from } = s.counter;
        n.here = n.count > 1 && n.here !== from ? UNKNOWN : from;
      }
      const way = n.ways.find((w) => wentBy(w, s, now));
      if (!way || !isExplained(way)) unexplained.add(id);
      if (way) n.seen.add(way);
      path.push(way);
      for (const p of pointers) n.pointers.get(p).add(evaluate(p, now));
      for (const p of [...pointers, ...keys]) {
        const [place, v] = [str(p), evaluate(p, now)];
        n.holds.set(place, n.holds.has(place) && !Object.is(n.holds.get(place), v) ? UNKNOWN : v);
      }
      visit = { node: n, way, step, id };
      for (const e of s.effects) memory.set(e.place, e.v, !!e.target);
    }
    visits.push(visit);
    if (path.length > 1) pathsOf(found.get(id)).set(path.map((w) => ways.of(w)).join(), path);
  }
  visits.forEach(({ node, way }, n) => {
    const next = visits[n + 1];
    if (next?.step.run !== visits[n].step.run || !way) return;
    if (!node.next.has(way)) node.next.set(way, new Set());
    node.next.get(way).add(next.id);
  });
  const staying = new Set(
    [...explained.opcodes].filter(([, { blocks }]) => isStaying(blocks)).map(([opcode]) => opcode),
  );
  for (const n of found.values()) if (typeof n.here !== 'number' || !staying.has(n.kind)) n.here = UNKNOWN;
  for (const id of unexplained) {
    const n = found.get(id);
    n.unexplained = new Set(
      visits.flatMap((v, k) => (v.id === id && visits[k + 1]?.step.run === v.step.run ? [visits[k + 1].id] : [])),
    );
    for (const other of [...found.keys()]) if (other.startsWith(`${id}@`)) found.delete(other);
  }
  // Loops behind a list of operands stay, and those that read the list are gone.
  const partly = (id, n, blocks, { ways, known }) => {
    for (const w of ways) {
      if (n.seen.has(w.first)) n.seen.add(w);
      n.next.set(w, n.next.get(w.first) ?? new Set());
    }
    n.ways = ways.map((w) => Object.assign(w, fixed.way(w)));
    for (const at of blocks.keys()) {
      const block = found.get(`${id}@${at}`);
      if (!block) continue;
      if (!known.has(at)) found.delete(block.id);
      else {
        const fill = (f) => withKnown(f, { known: known.get(at), bytes: n.bytes });
        const seen = new Set(block.seen);
        block.ways = block.ways.map((w) => {
          const filled = fixed.way(w, fill);
          if (seen.has(w)) block.seen.add(filled);
          if (block.next.has(w)) block.next.set(filled, block.next.get(w));
          return filled;
        });
      }
    }
  };
  const withoutLoops = (id, n) => {
    if (n.at !== 'start' || n.unexplained) return;
    const blocks = blocksOf.get(n.kind);
    const those = [n, ...[...blocks.keys()].map((at) => found.get(`${id}@${at}`))];
    n.isCaught = those.some((one) => one && [...one.seen].some(threw));
    if (typeof run.memory === 'string') n.bytes = { get: (at) => run.memory.charCodeAt(at) };
    const { ways, known } = unroll(n, blocks, explained.state, fixed) ?? {};
    if (known) return partly(id, n, blocks, { ways, known });
    if (!ways) return;
    // The loops are gone, and with them the entries for them. Where those went next is where these go.
    const loops = [...blocks.keys()].map((at) => found.get(`${id}@${at}`)).filter(Boolean);
    const went = new Set(loops.flatMap((l) => [...l.next.values()]).flatMap((ids) => [...ids]));
    for (const w of ways) {
      if (n.seen.has(w.first)) n.seen.add(w);
      if (!n.next.has(w.first)) n.next.set(w, went);
      else n.next.set(w, n.next.get(w.first));
    }
    n.ways = ways.map((w) => Object.assign(w, fixed.way(w)));
    for (const l of loops) found.delete(l.id);
  };
  for (const [id, n] of [...found]) withoutLoops(id, n);
  const byteAt = (at) =>
    typeof run.memory === 'string' ? run.memory.charCodeAt(at) : bytes.has(at) ? bytes.get(at) : UNKNOWN;
  const nodesAt = (pc) =>
    versions
      .get(pc)
      ?.map((_, n) => found.get(`${pc}${n ? `'${n}` : ''}`))
      .filter(Boolean) ?? [];
  const untried = { byteAt, program: run.memory, nodesAt, handlers };
  const about = { blocksOf: (kind) => blocksOf.get(kind), wantedOf: (kind) => wanted.get(kind), withoutLoops, untried };
  return { found, starts, initial, entry: visits[0].id, pointers, keys, run, visits, fixed, live, ...about };
}

// Objects that are found the same way during the whole run, such as the registers in `this.registers`, get one name,
// and conditions on tables that never change are recognised.
class Fixed {
  #held = null; // Which objects were in a place in memory, or went to a call or came from one, see heldIn()
  constructor(starts, written, { steps, isHandler, listed }) {
    this.steps = steps;
    this.listed = listed;
    this.isHandler = (v) => v instanceof Ref && isHandler(v);
    [{ run: this.run, initial: this.initial }] = starts;
    this.starts = starts;
    this.written = written;
    this.registers = new Map(); // Name of a scope -> { number, level }: where it was found first
    this.names = new Map([...this.run.things].map(([name, v]) => [v.id, name]));
  }
  #value(f, { run, initial } = this) {
    return evaluate(f, initial.at({ program: run.memory }));
  }
  // The object that a formula always stands for, or null.
  #object(f) {
    const [op, holder, key] = f;
    if (op === 'var' ? this.written.has(holder) || !holder.endsWith('.<this>') : op !== 'cell') return null;
    if (op === 'cell') {
      if (holder[0] !== 'object' || key[0] !== 'num' || typeof key[1] !== 'string') return null;
      if (this.written.has(`${this.#value(holder).id}.${key[1]}`)) return null;
    }
    const v = this.#value(f);
    if (!(v instanceof Ref) || v.what === 'text' || isCode(v)) return null;
    const name = this.names.get(v.id) ?? `o#${v.id}`;
    // In another run it is another object, but it has to be found the same way there.
    for (const { run, initial } of this.starts) {
      const other = this.#value(f, { run, initial });
      if (!(other instanceof Ref) || (run.things.has(name) && run.things.get(name) !== other)) return null;
    }
    this.names.set(v.id, name);
    for (const { run, initial } of this.starts) run.things.set(name, this.#value(f, { run, initial }));
    return ['object', name];
  }
  formula(f) {
    return change(f, (g) => this.#object(g) ?? g);
  }
  // The name for a scope that lies at one place during the whole run, or null. See src/scope-copies.js.
  scope(f) {
    if (!this.isSet(f)) return null;
    const values = this.starts.map((start) => this.#value(f, start));
    if (!values.every((v) => v instanceof Ref)) return null;
    const name = this.names.get(values[0].id) ?? `o#${values[0].id}`;
    // One name is one scope in each run, however it was found.
    if (this.starts.some(({ run }, n) => (run.things.get(name)?.id ?? values[n].id) !== values[n].id)) return null;
    this.names.set(values[0].id, name);
    // The register that it belongs to: 3 for `R[3].get.<scope 0>`.
    const number = [...walk(f)].flatMap((g) => (g[0] === 'cell' && Number.isInteger(g[2][1]) ? [g[2][1]] : []))[0];
    if (!this.registers.has(name)) this.registers.set(name, { number, level: levelOf(f[2][1]) });
    this.starts.forEach(({ run }, n) => run.things.set(name, values[n]));
    return ['object', name];
  }
  // What a formula stood for when each run began.
  valuesOf(f) {
    return this.starts.map((start) => this.#value(f, start));
  }
  // `fill`: puts in what else is known about a formula.
  way(w, fill = (f) => f) {
    const formula = (f) => this.formula(fill(f));
    // Of a write that another one follows, whether a call between them can have seen it.
    const isGone = (e) => {
      if (e.isSeen !== PERHAPS) return false;
      const next = w.effects.find((o) => o !== e && o.place === e.place && o.since > e.since);
      return !isLookedAt(e.target[0], w.calls.slice(e.since, next?.since), this);
    };
    return {
      ...w,
      conditions: w.conditions.map(([f, ...rest]) => [formula(f), ...rest]),
      effects: w.effects
        .filter((e) => !isGone(e))
        .map(({ isSeen, ...e }) => {
          // One that is left was seen for sure.
          return { ...e, ...(isSeen && { isSeen: true }), target: e.target?.map(formula) ?? null, f: formula(e.f) };
        }),
      calls: w.calls.map((c) => ({ ...c, f: formula(c.f) })),
      next: w.next && formula(w.next),
      ends: w.ends?.returns ? { returns: formula(w.ends.returns) } : w.ends,
    };
  }
  // Whether a formula stands for one thing during the whole run.
  isSet([op, a, key]) {
    if (op === 'object') return true;
    if (op === 'var') return !this.written.has(a);
    // Such as the scope around a scope.
    if (op !== 'cell' || key[0] !== 'num' || !this.isSet(a)) return false;
    const holders = this.starts.map((start) => this.#value(a, start));
    return holders.every((v) => v instanceof Ref && !this.written.has(`${v.id}.${key[1]}`));
  }
  // Whether two formulas stand for different objects during the whole run.
  isApart(f, g) {
    if (!this.isSet(f) || !this.isSet(g)) return false;
    return this.starts.every((start) => {
      const [a, b] = [this.#value(f, start), this.#value(g, start)];
      return a instanceof Ref && b instanceof Ref && a.id !== b.id;
    });
  }
  // Whether it is an array each time, so that an entry behind its end makes it longer.
  isArray(f) {
    return this.isSet(f) && this.starts.every((start) => this.#value(f, start)?.what === 'Array');
  }
  // Whether only the interpreter has this object, such as its stack: then no value of the program can be it.
  // It can lie in an object of the interpreter, `context.stack`, but in no other place.
  isKept(f) {
    if (!this.isSet(f) || (f[0] === 'cell' && !this.isKept(f[1]))) return false;
    this.#held ??= heldIn(this.steps);
    if (this.#held.has(str(f))) return false;
    return this.starts.every((start) => {
      const v = this.#value(f, start);
      const own = f[0] === 'cell' ? `${this.#value(f[1], start).id}.${f[2][1]}` : null;
      return v instanceof Ref && [...(this.#held.get(v.id) ?? [])].every((place) => place === own);
    });
  }
  // Whether it was seen in an object under one of these names.
  wasNamed(f, names) {
    if (!names.size) return false;
    this.#held ??= heldIn(this.steps);
    const nameIn = (place) => place.slice(place.indexOf('.') + 1);
    return this.valuesOf(f).some((v) => [...(this.#held.get(v?.id) ?? [])].some((place) => names.has(nameIn(place))));
  }
  // Whether it lay in a list under a number at any time.
  wasListed(f) {
    return this.starts.some((start) => this.listed.has(this.#value(f, start)?.id));
  }
  // Whether a formula, with the operands of an address filled in, asks only about the program and the lists of
  // handlers, and nothing ever writes there. That makes it a check of the interpreter, as long as it never fails.
  // Any other list that is only read can be the input: that a question about it had one answer so far proves nothing.
  isTable(f) {
    if (f[0] === 'num' || f[0] === 'object') return true;
    // A number in a variable can be the input as well, if the code did not set it itself.
    if (f[0] === 'var') return !this.written.has(f[1]) && (this.#isConstant(f[1]) || this.#isInterpreters(f));
    // The program can lie in an object that changes otherwise, `context.code`.
    if (f[0] === 'cell' && this.isSet(f) && this.#value(f) === this.run.memory) return true;
    if (f[0] === 'cell') return this.#isInterpreters(f[1]) && f.slice(1).every((a) => this.isTable(a));
    const [object, key] = memberOf(f);
    if (object) return this.#isInterpreters(object, key) && this.isTable(key);
    return COMPARES.has(f[0]) && f.slice(1).every((a) => this.isTable(a));
  }
  #isConstant(name) {
    return this.starts.every(({ run }) => run.constants?.has(name));
  }
  // Whether it asks if a register of the program is one that the interpreter has a name for, `NAMES.POSITION`.
  asksForOwnPlace([, ...sides]) {
    const isNamed = (f) => f[0] === 'cell' && typeof f[2][1] === 'string' && f[2][0] === 'num' && this.isSet(f[1]);
    return sides.some((f) => f[0] === 'num') && sides.some((f) => isNamed(f) && !this.#isWritten(f));
  }
  #isWritten([, object, key]) {
    return this.written.has(`${this.#value(object)?.id}.${key[1]}`);
  }
  // `key`: only this place of the list may never be written to. Without it that holds for the whole list.
  #isInterpreters(f, key) {
    const holder = this.#value(f);
    if (!(holder instanceof Ref)) return false;
    const place = `${holder.id}.${key?.[0] === 'num' ? key[1] : ''}`;
    const isWritten = key?.[0] === 'num' ? this.written.has(place) : [...this.written].some((p) => p.startsWith(place));
    if (isWritten) return false;
    if (holder === this.run.memory) return true;
    return [...this.initial.cells].some(([place, v]) => place.startsWith(`${holder.id}.`) && this.isHandler(v));
  }
  // Whether a question only looks for the place that this way uses then: "is there a variable with this name in the
  // inner scope, or in the one around it", "may this register be overwritten". A list can have two names, as a proxy
  // and as what is behind it, so only the key is compared. That an input is never asked like this is an assumption and
  // no proof, so a program without the question is `assumed` and not `checked`.
  asksForPlace(f, way) {
    const [object, key] = memberOf(f);
    if (!this.isSet(object ?? f)) return false;
    const used = [
      ...way.effects.flatMap((e) => [e.f, ...(e.target ? [placeOf(e)] : [])]),
      ...way.calls.map((c) => c.f),
      ...[way.next, way.ends?.returns].filter(Array.isArray),
    ];
    // Of a register that is asked about by what it holds, the place counts.
    const place = key?.[0] === 'cell' ? key[2] : key;
    const isIt = place ? (g) => same(g[2], place) : (g) => same(g[1], f);
    return used.some((u) => [...walk(u)].some((g) => g[0] === 'cell' && isIt(g)));
  }
}
// What a question about membership asks for: [object, key], or nothing for any other formula.
const memberOf = (f) => MEMBER[f[0] === 'call' ? f[1] : f[0]]?.(f) ?? [];
const MEMBER = {
  in: (f) => [f[2], f[1]],
  has: (f) => [f[2], f[3]],
  hasOwn: (f) => [f[3], f[4]],
  hasOwnProperty: (f) => [f[2], f[3]],
};
// Number of an object, or the text of a formula that a call was given -> the places where it was seen.
function heldIn(steps) {
  const held = new Map();
  const add = (key, place) => {
    if (!held.has(key)) held.set(key, new Set());
    held.get(key).add(place);
  };
  const hold = (v, place) => v instanceof Ref && add(v.id, place);
  for (const { stretches } of steps) {
    for (const s of stretches) {
      for (const [place, v] of s.reads) if (/^(\d|global)/.test(place ?? '')) hold(v, place);
      for (const e of s.effects) if (e.target) hold(e.v, e.place);
      for (const [, v] of s.aside) hold(v, IN_CALL);
      for (const { f, v } of s.calls) {
        hold(v, IN_CALL);
        for (const given of f.slice(3)) add(str(given), IN_CALL);
      }
    }
  }
  return held;
}
const IN_CALL = 'in a call';
const pathsOf = (n) => (n.paths ??= new Map());
class Numbers {
  #all = new Map();
  of(thing) {
    if (!this.#all.has(thing)) this.#all.set(thing, this.#all.size);
    return this.#all.get(thing);
  }
}
// What the recording says about formulas of a step. In a loop one has a value for each round, so it has none here.
function knownIn(step) {
  const known = new Map();
  for (const s of step.stretches)
    for (const [f, v] of s.known) known.set(f, known.has(f) && known.get(f) !== v ? UNKNOWN : v);
  return known;
}

// The formulas of the operands of an opcode.
function operandsOf(opcode, operands) {
  const all = new Map();
  for (const w of [...opcode.blocks.values()].flat()) {
    const effects = w.effects.filter((e) => !operands.isKey(e));
    const formulas = [
      // Of a question about two places each side counts: as values 7 and '7' are not the same.
      ...w.conditions.flatMap(([f, , kind]) => (kind === SAME_PLACE ? f.slice(1) : [f])),
      w.next, w.ends?.returns, ...w.calls.map((c) => c.f), ...effects.flatMap((e) => [e.f, ...(e.target ?? [])]),
    ]; // prettier-ignore
    for (const f of formulas) {
      if (!f) continue;
      for (const g of operands.in(f))
        for (const h of [g, ...[...walk(g)].filter(isEntry)])
          if (![...walk(h)].some(([op]) => op === 'next' || op === 'to')) all.set(str(h), h);
    }
  }
  return [...all.values()];
}

const placeIn = ([op]) => op === 'cell' || op === 'var';

// Functions of the VM: an instruction that stores the address behind itself and goes away, and one that later takes
// such an address and goes there. Null if calls and returns do not fit together on the recorded run.
export function functionsOf(visits, operands) {
  let stack = [];
  let run = null;
  const calls = new Map(); // Id of the calling instruction -> { to, back }
  const returns = new Set();
  const from = new Set(); // Lists and variables that an address to go back to was taken out of
  const storesAddress = (w) => w.effects.find((e) => e.target && keptAddress(e.f) !== null);
  for (const { node, way, step } of visits) {
    if (step.run !== run) [stack, run] = [[], step.run];
    if (!way || !way.next) continue;
    const stores = storesAddress(way);
    if (stores) {
      stack.push({ node: node.id, address: step.pc + keptAddress(stores.f) });
      continue;
    }
    if (operands.is(way.next)) continue;
    // With anything added to it, the address behind the call was only the same this time. If whole instructions are
    // counted, `back * 4 + 3` is how each address is made.
    const { f: place, by, more } = timesOf(way.next);
    if (!placeIn(place) || (by === 1 && more)) return null;
    if (stack.at(-1)?.address + more !== step.next) {
      if (way.conditions.some(([f]) => f[0] === 'threw')) continue; // On its way to a handler of errors
      return null;
    }
    const { node: caller } = stack.pop();
    if (calls.has(caller) && calls.get(caller).back !== `${step.next}`) return null;
    calls.set(caller, { back: `${step.next}` });
    returns.add(node.id);
    from.add(str(place[0] === 'cell' ? place[1] : place));
  }
  if (!calls.size) return null;
  for (const { node, way } of visits) {
    if (!way || !storesAddress(way)) continue;
    if (!operands.is(way.next)) return null; // Something else than the program chooses the function
    const [to, ...more] = node.next.get(way) ?? [];
    if (!to || more.length || returns.has(node.id)) return null;
    calls.set(node.id, { back: null, ...calls.get(node.id), to });
  }
  // Lists that hold nothing but such addresses are no memory of the program.
  return { calls, returns, from };
}
export function addressLists(explained) {
  const lists = new Map();
  for (const o of explained.opcodes.values()) {
    for (const e of [...o.blocks.values()].flat().flatMap((w) => w.effects)) {
      if (!e.target || e.target[1][1] === 'length') continue;
      const key = str(e.target[0]);
      lists.set(key, (lists.get(key) ?? true) && keptAddress(e.f) !== null);
    }
  }
  return new Set([...lists].filter(([, only]) => only).map(([key]) => key));
}
const wentBy = (w, s, now) =>
  w.path === s.path && w.ending === endKey(s.ends) && w.split.every((c) => isAsBefore(c, now));
// Whether two operands name one place, or two, as they did in this way
function isAsBefore([[, ...keys], answer], now) {
  const [a, b] = keys.map((f) => evaluate(f, now));
  return a !== UNKNOWN && b !== UNKNOWN && isOnePlace(a, b) === answer;
}

// `x - 1 - 1 + 1` as [x, -1]. A handler that takes two entries off and puts one on writes it like that.
export function stepsFrom(f) {
  let by = 0;
  for (; (f[0] === '+' || f[0] === '-') && isNum(f[2]); f = f[1]) by += f[0] === '+' ? f[2][1] : -f[2][1];
  return [f, by];
}

// The tops of stacks: places that move both up and down and are used to find other places, also to write there. A place
// that only reads is a cursor: where it begins and goes is a matter of the program and its input.
export function pointersOf(explained) {
  const moves = new Map(); // Text of the place -> { f, up, down }
  const keys = new Set(); // Places that say where something is written
  for (const o of explained.opcodes.values()) {
    for (const w of [...o.blocks.values()].flat()) {
      for (const { target } of w.effects) if (target) keys.add(str(stepsFrom(target[1])[0]));
      for (const e of w.effects) {
        const p = placeOf(e);
        const m = moves.get(str(p)) ?? { f: p, up: false, down: false, other: false };
        moves.set(str(p), m);
        const [from, by] = stepsFrom(e.f);
        if (!same(from, p)) m.other ||= !isNum(e.f);
        else if (by) m[by > 0 ? 'up' : 'down'] = true;
      }
    }
  }
  return [...moves].filter(([key, m]) => m.up && m.down && !m.other && keys.has(key)).map(([, m]) => m.f);
}

// The name that a function has which is made here with nothing from outside, as src/lift.js names objects.
const madeName = ([, maker, ...values]) => (values.length ? null : maker[1].replace('maker:', 'function:'));

// Fills the operands into the formulas of one instruction. `ways` are left that can be gone at this address.
export function blockOf(n, { live, fixed, operands, functions, lists, tables, leave, outputs, byteAt }) {
  if (n.unexplained) {
    return {
      id: n.id,
      pc: n.pc,
      ways: [],
      count: n.count,
      unexplained: { opcode: n.opcode, next: [...n.unexplained] },
    };
  }
  const fill = (f) =>
    fold(
      put(f, (g) => {
        if (g[0] === 'pc') return num(n.pc + g[1]);
        if (g[0] === 'opcode') return num(n.opcode);
        // Where the interpreter reads on after a loop that reads nothing of the program.
        if (g[0] === 'here' && n.at !== 'start' && n.here !== UNKNOWN) return num(n.here + g[1]);
        if (g[0] === 'at' && n.at !== 'start' && n.here !== UNKNOWN) {
          const v = byteAt(n.here + g[1]);
          return typeof v === 'number' ? num(v) : null;
        }
        if (g[0] === 'object' && n.makes?.has(g[1])) return ['guest', n.makes.get(g[1])];
        if (g[0] === 'closure' && n.makes?.has(madeName(g))) return ['guest', n.makes.get(madeName(g))];
        if (operands.is(g)) {
          if (live.has(g, n.kind, n.pc)) return live.asRead(g, n.pc, byteAt);
          const key = str(g);
          const v = n.operands.has(key) ? n.operands.get(key) : UNKNOWN; // One can be undefined
          return v === UNKNOWN || v instanceof Ref ? null : num(v);
        }
        const p = fixed.find((q) => same(q, g));
        return p ? num([...n.pointers.get(p)][0]) : null;
      }),
    );
  // What an interpreter does with the number of the next instruction before that one begins, `uses[c[p]]++`. It stands
  // in the program, if only one address can come next.
  const fillAhead = (w) => {
    const to = w.next ? fill(w.next) : null;
    if (!to || !isNum(to)) return fill;
    const ahead = (g) => {
      const v = g[0] === 'next' ? byteAt(to[1] + g[1]) : UNKNOWN;
      return typeof v === 'number' ? num(v) : g;
    };
    return (f) => fill(change(f, ahead));
  };
  // Where nothing ever threw, a call is just a call: an error there leaves the program, as it does in any function. But
  // a handler that caught one elsewhere and went on at a known place does so here as well.
  const caught = [...n.seen].some(threw);
  // What each question was answered by the ways, worked out once: an instruction that reads a long text asks hundreds.
  let answers = null;
  const isSplit = (f, answer) => {
    if (!answers) {
      answers = new Map();
      for (const [g, said] of n.ways.flatMap((o) => o.conditions)) {
        const key = str(fill(g));
        if (!answers.has(key)) answers.set(key, new Set());
        answers.get(key).add(said);
      }
    }
    return [...(answers.get(str(f)) ?? [])].some((said) => said !== answer);
  };
  const ways = new Map();
  for (const one of n.ways) {
    // Which place something is was settled before anything failed.
    const isPlaced = ([, , kind]) => kind === SAME_PLACE;
    const [placed, others] = [one.conditions.filter(isPlaced), one.conditions.filter((c) => !isPlaced(c))];
    const w = threw(one) ? { ...one, conditions: [...placed, ...others] } : one;
    if (!isExplained(w) || (!caught && threw(w) && !(w.next && isNum(fill(w.next))))) continue;
    const conditions = w.conditions.map(([f, answer, kind]) => {
      // Asked of both sides: as a value `7 === '7'` is false.
      const sides = kind === SAME_PLACE && f[0] === '===' ? f.slice(1).map(fill) : null;
      const filled = sides ? askPlace(...sides) : fill(f);
      const always = sides ? areSame(...sides) : alwaysSays(filled);
      return [always === null ? filled : num(always ? 1 : 0), answer];
    });
    // An operand decides this one: it can never go this way here.
    if (conditions.some(([f, answer]) => f[0] === 'num' && !!f[1] !== answer)) continue;
    // A check on tables that never change, which went the same way whenever it was made.
    const isCheck = conditions.map(([f, answer], k) => {
      if (f[0] === 'num' || f[0] === 'threw') return false;
      const isSure = tables.isTable(f);
      const [asked, , kind] = w.conditions[k];
      if (!isSure && !(kind === SAME_PLACE ? tables.asksForOwnPlace(f) : tables.asksForPlace(asked, one))) return false;
      if (isSplit(f, answer)) return false;
      leave(answer ? text(f) : `!(${text(f)})`, n.pc, isSure);
      return true;
    });
    const effects = [];
    const fillAll = fillAhead(w);
    for (const e of w.effects) {
      if (operands.isKey(e)) continue;
      if (fixed.some((p) => same(p, placeOf(e)))) continue;
      if (functions && e.target && lists.has(str(e.target[0]))) continue;
      const to = e.target ? ['cell', ...e.target.map(fillAll)] : ['var', e.place];
      const f = fillAll(e.f);
      // Two operands that name the same place here: what was written last stays.
      const earlier = effects.findLastIndex((o) => same(o.to, to));
      const was = effects[earlier];
      const isSeenByCall = () => e.target && isLookedAt(e.target[0], w.calls.slice(was.since, e.since), tables);
      if (was && !was.isSeen && !isSeenByCall()) effects.splice(earlier, 1);
      const { since, isHandler, isSeen, low } = e;
      // `list[2] = list[2]` makes a short list longer.
      const isNothing = same(to, f) && (!e.target || to[2][1] === 'length' || tables.isKept(e.target[0]));
      if (low || !isNothing) effects.push({ to, f, since, isHandler, isSeen, low });
    }
    const way = withoutUnused({
      conditions: [...conditions.filter(([f], k) => f[0] !== 'num' && !isCheck[k] && !operands.is(w.conditions[k][0]))],
      effects,
      end: endOf(n, one, fill, functions, operands, outputs),
      way: one,
      calls: w.calls.map((c) => callOf(fillAll(c.f), n.runs?.get(c.place))),
      cuts: new Set([...w.calls.keys()].filter((k) => takesEnd(w.calls[k].f))),
      moves: new Set([...w.calls.keys()].filter((k) => w.calls[k].moves)),
      tried: new Set([...w.calls.keys()].filter((k) => w.calls[k].isTried)),
      path: w.path,
      seen: n.seen.has(one),
    });
    // Ways that only differ in how they read the program are one.
    const key = str(way.conditions);
    if (!ways.has(key) || (way.seen && !ways.get(key).seen)) ways.set(key, way);
  }
  return { id: n.id, pc: n.pc, opcode: n.opcode, ways: withErrors([...ways.values()]), count: n.count };
}
// Whether a call takes the end off a list: `list.splice(list.length - n, n)`. The formulas of its instruction speak of
// the list as it was before, see #cutOff in src/shadow.js.
function takesEnd([op, name, list, start, count, ...more]) {
  if (op !== 'call' || name !== 'splice' || !start || more.length) return false;
  const [kind, from, by] = start;
  if (kind === 'num') return from < 0 && (!count || same(count, num(-from)));
  if (kind === 'neg') return !!count && same(from, count);
  if (!same(from, ['cell', list, num('length')])) return false;
  if (kind === '-') return !count || same(by, count);
  return kind === '+' && by[0] === 'num' && by[1] < 0 && (!count || same(count, num(-by[1])));
}
// Without the objects that an instruction makes and nobody uses, such as a function in a check of the interpreter. They
// are nothing that it does.
function withoutUnused(way) {
  const { conditions, effects, end, calls } = way;
  const isMaking = ([op]) => op === 'fresh' || op === 'closure';
  const others = calls.filter((f) => !isMaking(f));
  if (others.length === calls.length) return way;
  const formulas = [conditions.map(([f]) => f), effects.map(({ to, f }) => [to, f]), end, others];
  const used = new Set([...parts(formulas)].map(([, n]) => n));
  // A function holds what was made before it.
  for (let n = calls.length - 1; n >= 0; n--)
    if (used.has(n) && calls[n][0] === 'closure') for (const [, k] of parts(calls[n])) used.add(k);
  const isLeft = (f, n) => !isMaking(f) || used.has(n);
  const numberOf = (n) => calls.slice(0, n).filter(isLeft).length;
  return renumbered({ ...way, calls: calls.filter(isLeft) }, numberOf);
}
// A way whose calls have other numbers.
function renumbered(way, numberOf, make = (f) => f) {
  const renumber = (f) => make(change(f, (g) => (isStep(g) ? [g[0], numberOf(g[1])] : g)));
  const inEnd = (e) => {
    if (e.test) return { ...e, test: renumber(e.test), yes: inEnd(e.yes), no: inEnd(e.no) };
    return e.returns ? { ...e, returns: renumber(e.returns) } : e;
  };
  const inPlace = ([op, ...at]) => [op, ...at.map((a) => (Array.isArray(a) ? renumber(a) : a))];
  return {
    ...way,
    conditions: way.conditions.map(([f, ...rest]) => [renumber(f), ...rest]),
    effects: way.effects.map((e) => ({ ...e, to: inPlace(e.to), f: renumber(e.f), since: numberOf(e.since) })),
    end: inEnd(way.end),
    calls: way.calls.map(renumber),
    cuts: new Set([...way.cuts].map(numberOf)),
    moves: new Set([...way.moves].map(numberOf)),
    tried: new Set([...way.tried].map(numberOf)),
  };
}
const threw = (w) => w.conditions.some(([f]) => f[0] === 'threw');
// -1 stands for something that failed and is no step.
const isStep = (g) => (g[0] === 'result' || g[0] === 'threw') && g[1] >= 0;

// Where an operation failed once and the error was caught, each way that came past it says that it did not fail there.
// An operation that is no call, such as `object[key]`, becomes a step of those ways too.
function withErrors(ways) {
  const at = (w) => w.conditions.findIndex(([f]) => f[0] === 'threw');
  const stepOf = (w) => w.conditions[at(w)][0][1];
  const siteOf = (w) => w.path.split(' ').find((part) => part.endsWith('!true')) ?? '';
  const inOrder = (a, b) => stepOf(a) - stepOf(b) || siteOf(a).localeCompare(siteOf(b), 'en', { numeric: true });
  let all = ways;
  const failed = ways.flatMap((w, n) => (at(w) < 0 ? [] : [n])).sort((a, b) => inOrder(ways[a], ways[b]));
  for (const n of failed) {
    const k = stepOf(all[n]);
    const step = all[n].calls[k];
    const isTried = all[n].tried.has(k);
    const before = all[n].conditions.slice(0, at(all[n]));
    const cameBy = (w) =>
      same(w.calls.slice(0, Math.max(k, 0)), all[n].calls.slice(0, Math.max(k, 0))) &&
      !before.some((one) => w.conditions.some((other) => isOpposite(one, other))) &&
      !w.conditions.some(
        ([[op, m], answer]) => op === 'threw' && answer && (m < k || (m === k && same(w.calls[k], step))),
      );
    const past = (w) => {
      if (isTried && !(w.tried.has(k) && same(w.calls[k], step))) return withStep(w, k, step);
      return same(w.calls[k], step) ? w : null;
    };
    const failing = isTried ? lateFrom(all[n], k) : all[n];
    all = all.map((w, m) => {
      const passed = m !== n && cameBy(w) ? past(w) : null;
      if (passed) return { ...passed, conditions: [...passed.conditions, [['threw', k], false]] };
      return m === n ? failing : w;
    });
  }
  return all;
}
// Whether two answers cannot both be true: whoever is 7 is not 9.
function isOpposite([f, answer], [g, other]) {
  if (same(f, g)) return answer !== other;
  const isAsked = (h) => /^===?$/.test(h[0]) && isNum(h[2]);
  if (!isAsked(f) || !isAsked(g) || !same(f[1], g[1]) || !(answer || other)) return false;
  return same(f[2], g[2]) !== (answer && other);
}
// What was written before an operation that is no call says nothing to it: it can stand first.
const lateFrom = (w, k) => ({ ...w, effects: w.effects.map((e) => (e.since === k ? { ...e, since: k + 1 } : e)) });
function withStep(w, k, step) {
  // Behind a call the same formula can stand for something else.
  const isSame = (f) => w.calls.length <= k && same(f, step);
  const make = (f) => change(f, (g) => (isSame(g) ? ['result', k] : g));
  const moved = renumbered(w, (n) => (n >= k ? n + 1 : n), make);
  return { ...moved, calls: moved.calls.toSpliced(k, 0, step), tried: moved.tried.add(k) };
}
// All ['result', n] in there.
function* parts(x) {
  if (!x || typeof x !== 'object' || x instanceof Ref) return;
  if (isStep(x)) yield x;
  else for (const part of Object.values(x)) yield* parts(part);
}
// The `n`th call on one way through a handler.
export const callPlace = (at, { path }, n) => `${at} | ${path} | ${n}`;
// Where each call stands in its handler. It keeps that name when the loops around it are opened later.
const withPlaces = (at, way) => ({ ...way, calls: way.calls.map((c, n) => ({ ...c, place: callPlace(at, way, n) })) });
// A call that ran the interpreter again: `name` is the function of the program that ran, if it is always the same one,
// and `self` whether that needs to know what it was called on.
function callOf(f, guest) {
  if (!guest) return f;
  // `f.apply(self, list)` and `Reflect.apply(f, self, list)`: what is called is a value of the program.
  if (guest.through) return ['call', guest.through.name, ...f.slice(2 + guest.through.at)];
  const [op, callee, self, ...args] = f;
  const by = (op === 'call' || guest.isDirect) && guest.name ? ['guest', guest.name] : callee;
  if (op === 'call' && !guest.name) return f;
  return ['invoke', by, guest.self ? self : num(undefined), ...args];
}
// Replaces parts of a formula from the outside in: what `make` gives something for is done.
const put = (f, make) => make(f) ?? [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? put(a, make) : a))];

function endOf(n, w, fill, functions, operands, outputs) {
  if (w.ends?.returns) {
    const f = fill(w.ends.returns);
    if (f[0] !== 'num' || f[1] !== undefined || !outputs.length) return { returns: f };
    // It gives nothing back, but something it left in its memory was read afterwards.
    return { returns: outputs.length === 1 ? outputs[0] : ['list', ...outputs], isLeft: true };
  }
  if (typeof w.ends === 'string') return { go: `${n.base}@${w.ends}` };
  if (!w.next) return { stop: 'the recording ends here' };
  const call = functions?.calls.get(n.id);
  if (call)
    return call.back
      ? { go: call.back, call: call.to }
      : { stop: `the function at ${call.to} never came back`, call: call.to };
  if (functions?.returns.has(n.id) && !operands.is(w.next)) return { back: true };
  const to = fill(w.next);
  const went = [...(n.next.get(w) ?? [])];
  if (to[0] === 'num') return { go: went.find((id) => id.split("'")[0] === `${to[1]}`) ?? `${to[1]}` };
  if (!went.length) return { stop: `never ran: goes to ${text(to)}` };
  // To a place chosen by a value. That it was always one of these is no reason why another input goes there as well.
  return went.reduce((no, id) => ({ test: ['===', to, num(Number(id.split("'")[0]))], yes: { go: id }, no }), {
    stop: `never went to another place than ${went.map((id) => id.split("'")[0]).join(', ')} from ${n.pc}`,
  });
}
