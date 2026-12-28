// The instructions of a VM: what each address of its program held and did in one run.
import { Memory } from './explain.js';
import { evaluate, same, text, UNKNOWN, walk } from './formula.js';
import { fold, isNum, num } from './flow.js';
import { Ref } from './shadow.js';

const str = JSON.stringify;
export const placeOf = (e) => (e.target ? ['cell', ...e.target] : ['var', e.place]);

// Goes through one run and gives what each address held and did: Map id -> instruction. An address gets one entry for
// each version, if its code was changed between two visits.
export function instructionsOf(lifted, explained, index) {
  const run = lifted.runs[index];
  const memory = new Memory(run.things);
  const initial = new Memory(run.things);
  const found = new Map();
  const versions = new Map();
  const written = new Set();
  const pointers = pointersOf(explained);
  const wanted = new Map([...explained.opcodes].map(([opcode, o]) => [opcode, operandsOf(o, explained.operands)]));
  const visits = []; // One for each step: { node, way, step, id }
  const steps = lifted.steps.filter((s) => s.run === index);
  // What is read before anything wrote it was there from the beginning.
  for (const s of steps.flatMap((step) => step.stretches)) {
    const fresh = [...s.reads].filter(([place]) => !written.has(place));
    initial.found(fresh, { first: true });
    memory.found(fresh, { first: true });
    for (const e of s.effects) written.add(e.place);
  }
  for (const step of steps) {
    memory.found(step.stretches[0].reads);
    const known = new Map(step.stretches.flatMap((s) => [...s.known]));
    const here = memory.at({ pc: step.pc, opcode: step.opcode, program: run.memory, known });
    const operands = new Map(wanted.get(step.opcode).map((f) => [str(f), evaluate(f, here)]));
    const code = str([step.opcode, ...[...operands.values()].map(String)]);
    if (!versions.has(step.pc)) versions.set(step.pc, []);
    const those = versions.get(step.pc);
    if (!those.includes(code)) those.push(code);
    const version = those.indexOf(code);
    const id = `${step.pc}${version ? `'${version}` : ''}`;
    let visit;
    for (const s of step.stretches) {
      memory.found(s.reads);
      const now = memory.at({ pc: step.pc, opcode: step.opcode, program: run.memory });
      const node = s.at === 'start' ? id : `${id}@${s.at}`;
      if (!found.has(node)) {
        found.set(node, {
          id: node, base: id, pc: step.pc, at: s.at, opcode: step.opcode, operands, count: 0,
          ways: explained.opcodes.get(step.opcode).blocks.get(s.at),
          seen: new Set(), next: new Map(), pointers: new Map(pointers.map((p) => [p, new Set()])),
        }); // prettier-ignore
      }
      const n = found.get(node);
      n.count++;
      const way = n.ways.find((w) => w.path === s.path && sameEnd(w.ends, s.ends));
      if (way) n.seen.add(way);
      for (const p of pointers) n.pointers.get(p).add(evaluate(p, now));
      visit = { node: n, way, step, id };
      for (const e of s.effects) memory.set(e.place, e.v, !!e.target);
    }
    visits.push(visit);
  }
  visits.forEach(({ node, way }, n) => {
    const next = visits[n + 1];
    if (!next || !way) return;
    if (!node.next.has(way)) node.next.set(way, new Set());
    node.next.get(way).add(next.id);
  });
  return { found, initial, entry: visits[0].id, pointers, run, visits };
}
// The formulas of the operands of an opcode.
function operandsOf(opcode, operands) {
  const all = new Map();
  for (const w of [...opcode.blocks.values()].flat()) {
    const effects = w.effects.filter((e) => e.target || !operands.keys.has(e.place));
    const formulas = [
      ...w.conditions.map(([f]) => f), w.next, w.ends?.returns, ...w.calls.map((c) => c.f),
      ...effects.flatMap((e) => [e.f, ...(e.target ?? [])]),
    ]; // prettier-ignore
    for (const f of formulas) {
      if (!f) continue;
      for (const g of operands.in(f))
        if (![...walk(g)].some(([op]) => op === 'next' || op === 'to')) all.set(str(g), g);
    }
  }
  return [...all.values()];
}

// Functions of the VM: an instruction that stores the address behind itself and goes away, and one that later takes
// such an address and
// goes there. Null if calls and returns do not fit together on the recorded run.
export function functionsOf(visits, operands) {
  const stack = [];
  const calls = new Map(); // Id of the calling instruction -> { to, back }
  const returns = new Set();
  const storesAddress = (w) => w.effects.find((e) => e.target && e.f[0] === 'pc');
  for (const { node, way, step } of visits) {
    if (!way || !way.next) continue;
    const stores = storesAddress(way);
    if (stores) {
      stack.push({ node: node.id, address: step.pc + stores.f[1] });
      continue;
    }
    if (operands.is(way.next)) continue;
    if (stack.at(-1)?.address !== step.next) {
      if (way.conditions.some(([f]) => f[0] === 'threw')) continue; // On its way to a handler of errors
      return null;
    }
    const { node: caller } = stack.pop();
    calls.set(caller, { back: `${step.next}` });
    returns.add(node.id);
  }
  if (!calls.size) return null;
  for (const { node, way } of visits) {
    if (!way || !storesAddress(way)) continue;
    const [to, ...more] = node.next.get(way) ?? [];
    if (!to || more.length || returns.has(node.id)) return null;
    calls.set(node.id, { back: null, ...calls.get(node.id), to });
  }
  // Lists that hold nothing but such addresses are no memory of the program.
  return { calls, returns };
}
export function addressLists(explained) {
  const lists = new Map();
  for (const o of explained.opcodes.values()) {
    for (const e of [...o.blocks.values()].flat().flatMap((w) => w.effects)) {
      if (!e.target || e.target[1][1] === 'length') continue;
      const key = str(e.target[0]);
      lists.set(key, (lists.get(key) ?? true) && e.f[0] === 'pc');
    }
  }
  return new Set([...lists].filter(([, only]) => only).map(([key]) => key));
}
const sameEnd = (a, b) => (typeof a === 'string' ? a : !!a) === (typeof b === 'string' ? b : !!b);

// The tops of stacks: places that are used to find other places and that move both up and down.
function pointersOf(explained) {
  const moves = new Map(); // Text of the place -> { f, up, down }
  const keys = new Set();
  for (const o of explained.opcodes.values()) {
    for (const w of [...o.blocks.values()].flat()) {
      const formulas = [
        ...w.conditions.map(([f]) => f),
        ...w.effects.flatMap((e) => [e.f, ...(e.target ? [placeOf(e)] : [])]),
      ];
      for (const f of formulas) {
        for (const g of walk(f)) if (g[0] === 'cell') keys.add(str(g[2][0] === '+' && isNum(g[2][2]) ? g[2][1] : g[2]));
      }
      for (const e of w.effects) {
        const p = placeOf(e);
        const m = moves.get(str(p)) ?? { f: p, up: false, down: false, other: false };
        moves.set(str(p), m);
        if (e.f[0] === '+' && same(e.f[1], p) && isNum(e.f[2])) m[e.f[2][1] > 0 ? 'up' : 'down'] = true;
        else if (!isNum(e.f)) m.other = true;
      }
    }
  }
  return [...moves].filter(([key, m]) => m.up && m.down && !m.other && keys.has(key)).map(([, m]) => m.f);
}

// Fills the operands into the formulas of one instruction. `ways` are left that can be gone at this address.
export function blockOf(n, { fixed, operands, functions, lists }) {
  const fill = (f) =>
    fold(
      put(f, (g) => {
        if (g[0] === 'pc') return num(n.pc + g[1]);
        if (g[0] === 'opcode') return num(n.opcode);
        if (operands.is(g)) {
          const v = n.operands.get(str(g));
          return v === UNKNOWN || v === undefined || v instanceof Ref ? null : num(v);
        }
        const p = fixed.find((q) => same(q, g));
        return p ? num([...n.pointers.get(p)][0]) : null;
      }),
    );
  // Where nothing ever threw, a call is just a call: an error there leaves the program, as it does in any function.
  const threw = (w) => w.conditions.some(([f]) => f[0] === 'threw');
  const caught = [...n.seen].some(threw);
  const ways = new Map();
  for (const w of n.ways) {
    if (!caught && threw(w)) continue;
    const conditions = w.conditions.map(([f, answer]) => [fill(f), answer]);
    // An operand decides this one: it can never go this way here.
    if (conditions.some(([f, answer]) => f[0] === 'num' && !!f[1] !== answer)) continue;
    const effects = [];
    for (const e of w.effects) {
      if (!e.target && operands.keys.has(e.place)) continue;
      if (fixed.some((p) => same(p, placeOf(e)))) continue;
      if (functions && e.target && lists.has(str(e.target[0]))) continue;
      const to = e.target ? ['cell', ...e.target.map(fill)] : ['var', e.place];
      const f = fill(e.f);
      if (!same(to, f)) effects.push({ to, f });
    }
    const way = {
      conditions: [
        ...(caught && !threw(w) ? [[['threw'], false]] : []),
        ...conditions.filter(([f], k) => f[0] !== 'num' && !operands.is(w.conditions[k][0])),
      ],
      effects, end: endOf(n, w, fill, functions, operands), calls: w.calls.map((c) => fill(c.f)), seen: n.seen.has(w),
    }; // prettier-ignore
    // Ways that only differ in how they read the program are one.
    const key = str(way.conditions);
    if (!ways.has(key) || (way.seen && !ways.get(key).seen)) ways.set(key, way);
  }
  return { id: n.id, pc: n.pc, ways: [...ways.values()], count: n.count };
}
// Replaces parts of a formula from the outside in: what `make` gives something for is done.
const put = (f, make) => make(f) ?? [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? put(a, make) : a))];

function endOf(n, w, fill, functions, operands) {
  if (w.ends?.returns) return { returns: fill(w.ends.returns) };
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
  if (!went.length) return { stop: `goes to ${text(to)}` };
  // To one of several places, chosen by a value.
  return went
    .slice(1)
    .reduce((no, id) => ({ test: ['===', to, num(Number(id.split("'")[0]))], yes: { go: id }, no }), { go: went[0] });
}
