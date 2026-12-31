// What each value of an interpreter is: its position in the program, the program, registers, a stack, variables, output
// and so on. Told by how the instructions reach it, which their formulas say, and never by a name. Every role has the
// count it rests on. A choice of a person stands above all counts, and the rest is worked out around it.
import { placeRead } from './accessors.js';
import { evaluate, same, walk } from './formula.js';
import { placeOf, pointersOf } from './instructions.js';
import { CALC, isCode, Ref } from './shadow.js';

export const ROLES = [
  'position',
  'program',
  'stack',
  'registers',
  'variables',
  'memory',
  'output',
  'pointer',
  'counter',
  'key',
  'handlers',
  'unknown',
];
const FEW = 8; // Uses. Fewer make nothing sure
const STRONG = 0.95;
const LIKELY = 0.6;

const isLength = (f) => f[0] === 'cell' && f[2][0] === 'num' && f[2][1] === 'length';
const withoutStep = (f) => ((f[0] === '+' || f[0] === '-') && f[2][0] === 'num' ? f[1] : f);
const isCalculation = (f) => [...walk(f)].some(([op]) => op in CALC || op === 'call');
const share = (n, all) => (all ? n / all : 0);
const times = (n, all) => `${n} of ${all}`;

// Counted from the length of the list, also as it is in the middle of an instruction: `Math.max(a.length - 1, 0) + 1`.
function isFromEnd(f, holder) {
  const base = withoutStep(f);
  if (base[0] === 'call' && base[1] === 'max') return base.slice(3).some((g) => isFromEnd(g, holder));
  return isLength(base) && same(base[1], holder);
}
// How a cell of a list was picked.
function howPicked(key, holder, { operands, pointers }) {
  if (key[0] === 'num') return typeof key[1] === 'string' ? 'field' : 'fixed';
  if (operands.is(key)) return [...walk(key)].some(([op]) => op === 'op' || op === 'at') ? 'named' : 'fixed';
  const base = withoutStep(key);
  if (isFromEnd(base, holder)) return 'end';
  if (pointers.some((p) => same(p, base))) return 'pointer';
  return 'computed';
}

class Uses {
  constructor() {
    Object.assign(this, { read: {}, written: {}, reads: 0, writes: 0, calculated: 0, used: 0, shrinks: 0, grows: 0 });
    this.opcodes = new Set();
    this.pointers = new Set();
    this.objects = new Map(); // Run -> number of the object
    this.fields = 0;
  }
  of(...ways) {
    return ways.reduce((n, way) => n + (this.read[way] ?? 0) + (this.written[way] ?? 0), 0);
  }
  get all() {
    return this.reads + this.writes;
  }
}

// Every list and variable of the interpreter with the ways it is used, counted in steps.
function usesOf(lifted, explained, moments) {
  const { operands } = explained;
  const pointers = pointersOf(explained);
  const about = { operands, pointers };
  const lists = new Map(); // Text of the formula that finds it -> Uses
  const variables = new Map(); // Name -> { reads, writes, formulas, calculated }
  const listOf = (f) => {
    const key = JSON.stringify(f);
    if (!lists.has(key)) lists.set(key, Object.assign(new Uses(), { f }));
    return lists.get(key);
  };
  const variable = (name) => {
    if (!variables.has(name)) variables.set(name, { name, reads: 0, writes: 0, formulas: [], opcodes: new Set() });
    return variables.get(name);
  };
  const read = (f, count, opcode, inCalculation) => {
    for (const g of walk(f)) {
      if (g[0] === 'var') {
        const v = variable(g[1]);
        v.reads += count;
        v.opcodes.add(opcode);
      }
      if (g[0] !== 'cell' && g[0] !== 'char') continue;
      const how = howPicked(g[2], g[1], about);
      const list = listOf(g[1]);
      list.opcodes.add(opcode);
      if (how === 'field') {
        list.fields += count;
        continue;
      }
      if (how === 'pointer') list.pointers.add(JSON.stringify(withoutStep(g[2])));
      list.read[how] = (list.read[how] ?? 0) + count;
      list.reads += count;
      if (inCalculation) list.used += count;
    }
  };
  for (const { opcode, blocks } of explained.opcodes.values()) {
    for (const way of [...blocks.values()].flat()) {
      const { count } = way;
      const parts = [
        ...way.conditions.map(([f]) => f),
        ...way.calls.map((c) => placeRead(c.f)),
        way.next,
        way.ends?.returns,
      ];
      for (const f of parts) if (f) read(f, count, opcode, true);
      for (const e of way.effects) {
        const isUp = same(placeOf(e), withoutStep(e.f)) && e.f[0] === '+';
        if (!isUp) read(e.f, count, opcode, isCalculation(e.f));
        if (!e.target) {
          const v = variable(e.place);
          v.writes += count;
          v.opcodes.add(opcode);
          v.formulas.push({ f: e.f, count });
          continue;
        }
        const [holder, key] = e.target;
        const list = listOf(holder);
        list.opcodes.add(opcode);
        read(key, count, opcode, false);
        read(holder, 0, opcode, false);
        const how = howPicked(key, holder, about);
        if (isLength(['cell', holder, key])) {
          const step = isUp ? e.f[2][1] : 0;
          if (step > 0) list.grows += count;
          else list.shrinks += count;
          continue;
        }
        if (how === 'field') {
          list.fields += count;
          continue;
        }
        if (how === 'pointer') list.pointers.add(JSON.stringify(withoutStep(key)));
        list.written[how] = (list.written[how] ?? 0) + count;
        list.writes += count;
        if (isCalculation(e.f)) list.calculated += count;
      }
    }
  }
  findObjects(lifted, lists, moments);
  return { lists, variables, pointers };
}
// Which object each formula stands for in every run, seen where the run begins.
function findObjects(lifted, lists, moments) {
  const begins = new Map();
  for (const step of lifted.steps) if (!begins.has(step.run)) begins.set(step.run, step.n);
  for (const [run, n] of begins) {
    const at = moments.at(n);
    for (const list of lists.values()) {
      const v = evaluate(list.f, at);
      if (v instanceof Ref) list.objects.set(run, v);
      else if (typeof v === 'string') list.objects.set(run, v);
    }
  }
}

function sureness(part, uses) {
  if (part >= STRONG && uses >= FEW) return 'strong';
  return part >= LIKELY ? 'likely' : 'unsure';
}

// The role of a list, tried in this order.
function roleOfList(list, { runs, hasStack }) {
  const objects = [...list.objects];
  const isAll = (test) => objects.length > 0 && objects.every(([run, v]) => test(v, runs[run]));
  if (isAll((v, run) => v === run.memory || v === run.handlers)) return null; // Added by themselves
  const { all, writes, reads } = list;
  const atTop = list.of('end', 'pointer');
  const isBothWays =
    list.pointers.size > 0 || (list.shrinks > 0 && list.grows > 0) || (list.read.end && list.written.end);
  if (isBothWays && share(atTop, all) >= 0.5)
    return { role: 'stack', part: share(atTop, all), why: `reached at its moving end in ${times(atTop, all)} uses` };
  const added = list.written.end ?? 0;
  if (writes && share(added, writes) >= LIKELY && !list.shrinks && !reads)
    return {
      role: 'output',
      part: share(added, writes),
      why: `only gets longer: ${times(added, writes)} writes at its end, never read by an instruction`,
    };
  const named = list.of('named', 'fixed');
  if (writes && share(named, all) >= 0.5) {
    const calculated = share(list.calculated, writes) + share(list.used, reads);
    const why = `an operand says which one in ${times(named, all)} uses; ${times(list.calculated, writes)} writes are calculated`;
    // Beside a stack, what is only moved to and from it are the variables of the program.
    const role = hasStack && calculated < 0.5 ? 'variables' : 'registers';
    return { role, part: share(named, all), why };
  }
  if (writes) {
    const computed = list.of('computed');
    return {
      role: 'memory',
      part: share(computed, all),
      why: `the program works out which cell in ${times(computed, all)} uses`,
    };
  }
  return {
    role: 'unknown',
    part: 0,
    why: `read ${reads} times by ${list.opcodes.size} opcodes, never written: a table`,
  };
}

function roleOfVariable(v, { position, pointers, operands, hasRegisters }) {
  const self = ['var', v.name];
  if (v.name === position) return null;
  if (operands.keys.has(v.name))
    return { role: 'key', part: 1, why: `only used to decode operands, changed in ${v.writes} steps` };
  if (pointers.some((p) => same(p, self)))
    return { role: 'pointer', part: 1, why: `goes up and down and picks cells, changed in ${v.writes} steps` };
  const sum = (test) => v.formulas.filter(({ f }) => test(f)).reduce((n, { count }) => n + count, 0);
  if (!v.writes) return { role: 'unknown', part: 0, why: `read in ${v.reads} steps, never written` };
  const steps = new Set(
    v.formulas.map(({ f }) =>
      f[0] === '+' && same(f[1], self) && f[2][0] === 'num' && typeof f[2][1] === 'number' ? Math.sign(f[2][1]) : 0,
    ),
  );
  if (steps.size === 1 && !steps.has(0))
    return {
      role: 'counter',
      part: 1,
      why: `only ${steps.has(1) ? 'goes up' : 'goes down'} by a fixed number, in ${v.writes} steps`,
    };
  const added = sum((f) => f[0] === '+' && same(f[1], self));
  const onlyItself = v.reads <= added;
  if (added && onlyItself && share(added, v.writes) >= LIKELY)
    return {
      role: 'output',
      part: share(added, v.writes),
      why: `only gets longer, in ${times(added, v.writes)} writes, and nothing else reads it`,
    };
  const calculated = sum(isCalculation);
  if (calculated && !hasRegisters)
    return {
      role: 'registers',
      part: share(calculated, v.writes),
      why: `a variable of its own; ${times(calculated, v.writes)} writes are calculated`,
    };
  return {
    role: 'variables',
    part: LIKELY,
    why: `a variable of the interpreter that lasts, written in ${v.writes} steps`,
  };
}

// [{ role, slot, name, sure, why, kind, chosen, objects }], what matters most first. `slot` is what a person names it
// by: `#17` for the object with that number, `s0.4` for a variable. `objects`: Map run -> the list in that run.
// `choices`: Map slot -> role.
export function rolesOf(lifted, explained, moments, choices = new Map()) {
  const { runs } = lifted;
  const { lists, variables, pointers } = usesOf(lifted, explained, moments);
  const out = [];
  const add = (slot, kind, found, more) => {
    const chosen = choices.get(slot);
    const { role, part, why } = found ?? { role: 'unknown', part: 0, why: 'no rule fits how it is used' };
    out.push({
      role: chosen ?? role,
      slot,
      kind,
      sure: chosen ? 'chosen' : role === 'unknown' ? 'unsure' : sureness(part, more.uses),
      why: chosen && chosen !== role ? `chosen by a person; worked out was ${role}: ${why}` : why,
      ...more,
    });
  };
  const slotOf = (list) => {
    const [, v] = [...list.objects][0] ?? [];
    return v instanceof Ref ? `#${v.id}` : typeof v === 'string' ? 'text' : null;
  };
  // Two formulas can find the same object.
  const merged = new Map();
  for (const list of lists.values()) {
    const slot = slotOf(list);
    if (!slot || [...list.objects.values()].some((v) => isCode(v))) continue;
    if (!merged.has(slot)) merged.set(slot, Object.assign(list, { formulas: [list.f] }));
    else mergeInto(merged.get(slot), list);
  }
  // What the dispatcher itself reads.
  const own = (role, of, why) => {
    const objects = new Map(runs.map((run) => [run.index, of(run)]).filter(([, v]) => v));
    if (!objects.size) return;
    const [v] = objects.values();
    const { formulas = [] } =
      [...lists.values()].find((l) => [...l.objects].some(([run, o]) => objects.get(run) === o)) ?? {};
    add(
      v instanceof Ref ? `#${v.id}` : 'text',
      'list',
      { role, part: 1, why },
      { uses: lifted.states.length, objects, fields: 0, formulas },
    );
  };
  const isOwn = (list) => [...list.objects].every(([run, v]) => v === runs[run].memory || v === runs[run].handlers);
  own('program', (run) => run.memory, 'the dispatcher reads every opcode here');
  own('handlers', (run) => run.handlers, 'the dispatcher takes the function for each opcode from here');
  const chosenStack = [...choices.values()].includes('stack');
  const isStack = (list) => roleOfList(list, { runs, hasStack: false })?.role === 'stack';
  const hasStack = chosenStack || [...merged.values()].some(isStack);
  for (const [slot, list] of merged)
    if (!isOwn(list) && list.all)
      add(slot, 'list', roleOfList(list, { runs, hasStack }), {
        uses: list.all,
        objects: list.objects,
        fields: list.fields,
        formulas: list.formulas,
      });

  const position = runs.find((r) => r.pc)?.pc;
  const about = {
    position,
    pointers,
    operands: explained.operands,
    hasRegisters: out.some((r) => r.role === 'registers'),
  };
  const { length } = lifted.states;
  const why = 'the address of every opcode the dispatcher picked was read from it';
  if (position) add(position, 'variable', { role: 'position', part: 1, why }, { uses: length });
  else
    add(
      'position',
      'variable',
      { role: 'position', part: LIKELY, why: 'not kept in one place, only seen at the dispatcher' },
      { uses: length },
    );
  for (const v of variables.values()) {
    if (v.name === position || !explained.state.has(v.name) || holdsObject(v.name, runs, moments)) continue;
    add(v.name, 'variable', roleOfVariable(v, about), { uses: v.reads + v.writes });
  }
  out.sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || b.uses - a.uses);
  const counts = new Map();
  for (const r of out) {
    const n = (counts.get(r.role) ?? 0) + 1;
    counts.set(r.role, n);
    const given = lifted.variables.get(r.slot);
    const wish = r.kind === 'variable' && r.role === 'variables' ? 'variable' : r.role;
    r.name = r.kind === 'variable' && given?.length > 1 ? given : `${wish}${n > 1 ? n : ''}`;
  }
  return out;
}
function mergeInto(list, other) {
  list.formulas.push(other.f);
  for (const key of ['reads', 'writes', 'calculated', 'used', 'shrinks', 'grows', 'fields']) list[key] += other[key];
  for (const kind of ['read', 'written'])
    for (const [how, n] of Object.entries(other[kind])) list[kind][how] = (list[kind][how] ?? 0) + n;
  for (const kind of ['opcodes', 'pointers']) for (const x of other[kind]) list[kind].add(x);
}
// A variable whose value is a list has no role, the list has it. One that holds a function is part of the interpreter.
function holdsObject(name, runs, moments) {
  const { states } = moments;
  return runs.some((run) => {
    const id = states.id(moments.keyOf(name, run));
    const first = id === undefined ? null : states.history(id).next().value;
    const v = first ? first.v : id === undefined ? undefined : states.beginning(id);
    return v instanceof Ref && v.what !== 'text';
  });
}
