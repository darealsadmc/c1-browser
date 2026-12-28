// From the formulas of a VM (src/explain.js) to its program: a listing of its instructions, and code that a person
// can read.
// The code is JavaScript and runs, which is how the tests prove it.
import { Memory } from './explain.js';
import { change, evaluate, parts, same, text, UNKNOWN, walk } from './formula.js';
import { CALC, Ref } from './shadow.js';
import { structure } from './structure.js';

const str = JSON.stringify;
const num = (v) => ['num', v];
const isNum = (f) => f[0] === 'num' && typeof f[1] === 'number';
const placeOf = (e) => (e.target ? ['cell', ...e.target] : ['var', e.place]);

// Calculates what is known.
const fold = (f) =>
  change(f, (g) => {
    if (g[0] === '+' && isNum(g[2]) && g[1][0] === '+' && isNum(g[1][2])) {
      const sum = g[1][2][1] + g[2][1];
      return sum ? ['+', g[1][1], num(sum)] : g[1][1];
    }
    if (!CALC[g[0]] || !parts(g).every((a) => a[0] === 'num')) return g;
    return num(CALC[g[0]](...parts(g).map((a) => a[1])));
  });

// ---- Instructions
// ------------------------------------------------------------------------------------------------------------------

// Goes through one run and gives what each address held and did: Map id -> { id, pc, at, opcode, count, ways, seen,
// next }.
// An address whose code was changed between two visits gets one entry for each version.
function instructionsOf(lifted, explained, index) {
  const run = lifted.runs[index];
  const memory = new Memory(run.things);
  const found = new Map();
  const versions = new Map();
  const steps = lifted.steps.filter((s) => s.run === index);
  const pointers = pointersOf(explained);
  let before = null;
  const operandsOf = new Map();
  for (const [opcode, o] of explained.opcodes) {
    const used = new Set();
    const see = (f) => {
      if (f) for (const [op, n] of walk(f)) if (op === 'op') used.add(n);
    };
    for (const ways of o.blocks.values()) {
      for (const w of ways) {
        [...w.conditions.map(([f]) => f), w.next, w.ends?.returns, ...w.calls.map((c) => c.f)].forEach(see);
        for (const e of w.effects) [e.f, ...(e.target ?? [])].forEach(see);
      }
    }
    operandsOf.set(
      opcode,
      [...used].sort((a, b) => a - b),
    );
  }
  const initial = new Memory(run.things);
  const written = new Set();
  for (const step of steps) {
    // Operand bytes can lie behind what an earlier step wrote, so the memory is kept as it was at each moment.
    memory.found(step.stretches[0].reads);
    for (const s of step.stretches) {
      initial.found([...s.reads].filter(([place]) => !written.has(place)));
      for (const e of s.effects) written.add(e.place);
    }
    const here = memory.at({ pc: step.pc, opcode: step.opcode, program: run.memory });
    const operands = new Map(operandsOf.get(step.opcode).map((n) => [n, evaluate(['op', n], here)]));
    const code = str([step.opcode, ...[...operands.values()].map(String)]);
    if (!versions.has(step.pc)) versions.set(step.pc, []);
    const known = versions.get(step.pc);
    if (!known.includes(code)) known.push(code);
    const version = known.indexOf(code);
    const id = `${step.pc}${version ? `'${version}` : ''}`;
    if (before) before.next.set(before.last, id);
    let last = null;
    for (const s of step.stretches) {
      memory.found(s.reads);
      const now = memory.at({ pc: step.pc, opcode: step.opcode, program: run.memory });
      const node = s.at === 'start' ? id : `${id}@${s.at}`;
      if (!found.has(node)) {
        const ways = explained.opcodes.get(step.opcode).blocks.get(s.at);
        found.set(node, { id: node, base: id, pc: step.pc, at: s.at, opcode: step.opcode, operands, count: 0, ways, seen: new Set(), next: new Map(), pointers: new Map() }); // prettier-ignore
      }
      const n = found.get(node);
      n.count++;
      const way = n.ways.find((w) => w.path === s.path && sameEnd(w.ends, s.ends));
      if (way) n.seen.add(way);
      for (const p of pointers) {
        const v = evaluate(p, now);
        if (!n.pointers.has(p)) n.pointers.set(p, new Set());
        n.pointers.get(p).add(v);
      }
      last = { next: n.next, last: way };
      for (const e of s.effects) memory.set(e.place, e.v, !!e.target);
    }
    before = last;
  }
  return { found, initial, entry: `${steps[0].pc}`, pointers, run };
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

// ---- Blocks -------------------------------------------------------------------------------------------------------
// -----------------

// Fills the operands into the formulas of one instruction and gives a block for structure().
function blockOf(n, fixed) {
  const fill = (f) =>
    fold(
      change(f, (g) => {
        if (g[0] === 'op') {
          const v = n.operands.get(g[1]);
          return v === UNKNOWN || v === undefined ? g : num(v);
        }
        if (g[0] === 'pc') return num(n.pc + g[1]);
        if (g[0] === 'opcode') return num(n.opcode);
        for (const p of fixed) if (same(p, g)) return num([...n.pointers.get(p)][0]);
        return g;
      }),
    );
  const ways = [];
  for (const w of n.ways) {
    const conditions = w.conditions.map(([f, answer]) => [fill(f), answer]);
    // An operand decides this one: it can never go this way here.
    if (conditions.some(([f, answer]) => f[0] === 'num' && !!f[1] !== answer)) continue;
    const effects = [];
    for (const e of w.effects) {
      if (fixed.some((p) => same(p, placeOf(e)))) continue;
      const to = e.target ? ['cell', ...e.target.map(fill)] : ['var', e.place];
      const f = fill(e.f);
      if (!same(to, f)) effects.push({ to, f });
    }
    let end;
    if (w.ends?.returns) end = { returns: fill(w.ends.returns) };
    else if (typeof w.ends === 'string') end = { go: `${n.base}@${w.ends}` };
    else if (!w.next) end = { stop: 'the recording ends here' };
    else {
      const to = fill(w.next);
      const went = n.next.get(w);
      if (isNum(to)) end = { go: went && went.split("'")[0] === `${to[1]}` ? went : `${to[1]}` };
      else end = went ? { go: went, computed: to } : { stop: `goes to ${text(to)}` };
    }
    ways.push({
      conditions: conditions.filter(([f]) => f[0] !== 'num'),
      effects, end,
      calls: w.calls.map((c) => fill(c.f)), seen: n.seen.has(w), proven: w.proven,
    }); // prettier-ignore
  }
  return { id: n.id, pc: n.pc, ways, count: n.count };
}

// Puts effects that all happen at once into an order. What would read a place that was just changed goes through a
// helper variable.
function inOrder(effects, helper) {
  const out = [];
  let left = [...effects];
  while (left.length) {
    const free = left.find((e) => !left.some((o) => o !== e && reads(o, e.to)));
    if (free) {
      out.push(free);
      left = left.filter((e) => e !== free);
      continue;
    }
    const [e] = left;
    const saved = helper();
    out.push({ to: saved, f: e.to });
    left = left.map((o) => (o === e ? o : { to: swap(o.to, e.to, saved, true), f: swap(o.f, e.to, saved) }));
  }
  return out;
}
const swap = (f, what, by, onlyInside) =>
  onlyInside
    ? [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? swap(a, what, by) : a))]
    : change(f, (g) => (same(g, what) ? by : g));

// Whether a statement reads a place that `to` may be.
const reads = (e, to) => mentions(e.f, to) || (e.to[0] === 'cell' && (mentions(e.to[1], to) || mentions(e.to[2], to)));
const mentions = (f, to) => [...walk(f)].some((g) => mayBe(g, to));
function mayBe(a, b) {
  if (a[0] !== b[0]) return false;
  if (a[0] === 'var') return a[1] === b[1];
  if (a[0] !== 'cell') return false;
  if (!same(a[1], b[1])) return false;
  if (a[2][0] === 'num' && b[2][0] === 'num') return a[2][1] === b[2][1];
  // An index is not the word "length".
  return ![a, b].some((c) => c[2][0] === 'num' && typeof c[2][1] === 'string');
}

// Blocks with statements and an end, from the ways of an instruction: one, and one more for each side that does
// something of its own.
function asBlocks(b, helper) {
  const side = (w) => {
    const calls = w.calls.map((f, n) => ({ call: f, result: n }));
    if (!calls.length) return { ...w.end, body: inOrder(w.effects, helper) };
    const names = calls.map(() => helper());
    const named = (f) => change(f, (g) => (g[0] === 'result' ? names[g[1]] : g));
    const effects = inOrder(w.effects.map((e) => ({ to: named(e.to), f: named(e.f) })), helper); // prettier-ignore
    return {
      ...w.end,
      body: [...calls.map(({ call }, n) => ({ to: names[n], f: named(call), kept: true })), ...effects],
    };
  };
  const build = (ways) => {
    if (!ways.length) return { stop: `never went another way at ${b.pc}` };
    const [first] = ways;
    if (ways.length === 1 && !first.conditions.length) return side(first);
    if (!first.conditions.length) return side(first);
    const [[test]] = first.conditions;
    const key = str(test);
    const without = (w) => ({ ...w, conditions: w.conditions.filter(([f]) => str(f) !== key) });
    const has = (w, a) => w.conditions.every(([f, x]) => str(f) !== key || x === a);
    const yes = build(ways.filter((w) => has(w, true)).map(without));
    const no = build(ways.filter((w) => has(w, false)).map(without));
    return choice(test, yes, no);
  };
  const end = build(b.ways);
  const blocks = [];
  const block = (id, { body = [], ...rest }) => {
    const at = { id, pc: b.pc, body: body.map((s) => ({ ...s, pc: b.pc })) };
    blocks.push(at);
    const split = (e) => {
      if (e.test) return { test: condition(e.test), yes: split(e.yes), no: split(e.no) };
      if (!e.body?.length) return e;
      const side = `${b.id}/${blocks.length}`;
      block(side, e);
      return { go: side };
    };
    at.end = split(rest);
  };
  block(b.id, end);
  return blocks;
}
// Only whether it is true matters.
const condition = (f) => (f[0] === 'number' || f[0] === 'bool' ? condition(f[1]) : f);
// `c ? a : b` instead of two sides, when all they do is give one place another value.
function choice(test, yes, no) {
  const [a, b] = [yes.body ?? [], no.body ?? []];
  if (yes.go !== undefined && yes.go === no.go && a.length === 1 && b.length === 1 && same(a[0].to, b[0].to)) {
    const f =
      a[0].f[1] === 1 && b[0].f[1] === 0 && isNum(a[0].f) && isNum(b[0].f)
        ? ['number', test]
        : ['?', test, a[0].f, b[0].f];
    return { go: yes.go, body: [{ to: a[0].to, f }] };
  }
  return { test, yes, no };
}

const endsOf = (end) => (end.test ? [...endsOf(end.yes), ...endsOf(end.no)] : [end]);

// Joins blocks that always follow each other.
function join(blocks, entry) {
  const all = new Map(blocks.map((b) => [b.id, b]));
  const into = new Map();
  for (const b of blocks)
    for (const e of endsOf(b.end)) if (e.go !== undefined) into.set(e.go, (into.get(e.go) ?? 0) + 1);
  for (const id of [...all.keys()]) {
    const b = all.get(id);
    if (!b) continue;
    while (
      b.end.go !== undefined &&
      b.end.go !== b.id &&
      b.end.go !== entry &&
      into.get(b.end.go) === 1 &&
      !b.end.computed
    ) {
      const next = all.get(b.end.go);
      if (!next) break;
      all.delete(next.id);
      b.body.push(...next.body);
      b.end = next.end;
    }
  }
  return [...all.values()];
}

// ---- Fewer statements
// --------------------------------------------------------------------------------------------------------------

// Which places are read before they are written, from the beginning of each block on.
function liveness(blocks) {
  const live = new Map(blocks.map((b) => [b.id, new Map()]));
  const after = (end) => {
    if (end.test) {
      const out = new Map([...after(end.yes), ...after(end.no)]);
      reading(end.test, out);
      return out;
    }
    const out = new Map(live.get(end.go) ?? []);
    if (end.returns) reading(end.returns, out);
    return out;
  };
  const reading = (f, out) => {
    for (const g of walk(f)) if (g[0] === 'var' || g[0] === 'cell') out.set(str(g), g);
  };
  const over = (s, out) => {
    if (s.to && isFixed(s.to)) out.delete(str(s.to));
    reading(s.f, out);
    if (s.to[0] === 'cell') [s.to[1], s.to[2]].forEach((f) => reading(f, out));
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const b of [...blocks].reverse()) {
      const out = after(b.end);
      for (const s of [...b.body].reverse()) over(s, out);
      if (out.size !== live.get(b.id).size) {
        live.set(b.id, out);
        changed = true;
      }
    }
  }
  return { after };
}
const isFixed = (p) => p[0] === 'var' || (p[0] === 'cell' && p[2][0] === 'num');
const size = (f) => [...walk(f)].length;
const simple = (f) => f[0] === 'num' || (f[0] === 'var' && !/^[sf]\d/.test(f[1]));

// Writes a value where it is used, if that is once and nothing it was made of changes in between, and drops what
// nobody reads.
function propagate(blocks, scalars) {
  const { after } = liveness(blocks);
  const wanted = (live, p) => [...live.values()].some((q) => mayBe(q, p) || mayBe(p, q));
  let changed = false;
  for (const b of blocks) {
    const live = after(b.end);
    for (let n = b.body.length - 1; n >= 0; n--) {
      const s = b.body[n];
      if (!s.to || !isFixed(s.to) || !scalars(s.to)) continue;
      // Where the value is used until the place gets another one.
      const uses = [];
      let ended = false;
      let clear = true;
      const inputs = [...walk(s.f)].filter((g) => g[0] === 'var' || g[0] === 'cell');
      for (let k = n + 1; k < b.body.length && !ended; k++) {
        const o = b.body[k];
        const times = count(o.f, s.to) + (o.to[0] === 'cell' ? count(o.to[1], s.to) + count(o.to[2], s.to) : 0);
        if (reads(o, s.to) && !times) clear = false; // Through an index that is not known
        if (times) uses.push({ k, times, clear });
        if (inputs.some((g) => mayBe(o.to, g) || mayBe(g, o.to)) || (s.kept && o.kept)) clear = false;
        if (same(o.to, s.to)) ended = true;
        else if (mayBe(o.to, s.to)) clear = false;
      }
      const inEnd = ended ? 0 : countEnd(b.end, s.to);
      const later = !ended && (wanted(live, s.to) || inEnd > 0);
      const total = uses.reduce((t, u) => t + u.times, 0);
      if (!total && !later) {
        if (s.kept) continue;
        b.body.splice(n, 1);
        changed = true;
        continue;
      }
      const tiny = simple(s.f);
      const onlyHere = !later && total === 1;
      if (uses.length && uses.every((u) => u.clear) && !s.kept && (tiny || onlyHere) && size(s.f) < 60) {
        for (const u of uses) {
          const o = b.body[u.k];
          b.body[u.k] = { ...o, to: swap(o.to, s.to, s.f, true), f: fold(swap(o.f, s.to, s.f)) };
        }
        if (!later) b.body.splice(n, 1);
        changed = true;
        continue;
      }
      // A value that only decides where to go next.
      const { test } = b.end;
      if (
        !ended &&
        test &&
        clear &&
        !total &&
        !s.kept &&
        inEnd === count(test, s.to) &&
        inEnd > 0 &&
        (inEnd === 1 || tiny)
      ) {
        const sides = [b.end.yes, b.end.no].some((e) => wanted(after(e), s.to));
        if (!sides || tiny) {
          b.end.test = condition(fold(swap(test, s.to, s.f)));
          if (!sides) b.body.splice(n, 1);
          changed = true;
        }
      } else if (!ended && b.end.returns && clear && !total && !s.kept && inEnd === 1) {
        b.end.returns = swap(b.end.returns, s.to, s.f);
        b.body.splice(n, 1);
        changed = true;
      }
    }
  }
  return changed;
}
const count = (f, p) => [...walk(f)].filter((g) => same(g, p)).length;
const countEnd = (end, p) =>
  end.test ? count(end.test, p) + countEnd(end.yes, p) + countEnd(end.no, p) : end.returns ? count(end.returns, p) : 0;

// ---- Names and text
// ----------------------------------------------------------------------------------------------------------------

const AS = {
  u32: (f) => ['>>>', f, num(0)], i32: (f) => ['|', f, num(0)], u8: (f) => ['&', f, num(255)], u16: (f) => ['&', f, num(65535)],
  i8: (f) => ['>>', ['<<', f, num(24)], num(24)], i16: (f) => ['>>', ['<<', f, num(16)], num(16)], f64: (f) => f,
}; // prettier-ignore
const written = (f) => change(f, (g) => (AS[g[0]] ? AS[g[0]](g[1]) : g));

// Finds out what the arrays of the interpreter are to the VM, and calls them something short.
function namesFor(blocks, program, initial, fixed) {
  const holders = new Map(); // Text of the holder -> { f, open: is it used with an index that is not known }
  const scalars = new Map();
  const see = (f) => {
    for (const g of f ? walk(f) : []) {
      if (g[0] === 'cell') {
        const h = holders.get(str(g[1])) ?? { f: g[1], open: false, keys: new Set() };
        holders.set(str(g[1]), h);
        if (g[2][0] !== 'num' || typeof g[2][1] === 'string') h.open = true;
        else h.keys.add(g[2][1]);
      }
      if (g[0] === 'var') scalars.set(g[1], g);
    }
  };
  const ending = (end) => {
    if (end.test) [see(end.test), ending(end.yes), ending(end.no)];
    see(end.returns);
  };
  for (const b of blocks) {
    for (const s of b.body) [s.f, s.to].forEach(see);
    ending(b.end);
  }
  const stacks = new Set(fixed.filter((p) => p[0] === 'cell' && p[2][1] === 'length').map((p) => str(p[1])));
  const names = new Map();
  const taken = new Set();
  const call = (wish) => {
    let name = wish;
    for (let n = 2; taken.has(name); n++) name = `${wish}${n}_`;
    taken.add(name);
    return name;
  };
  const valueOf = (f) => evaluate(f, initial.at({ program }));
  for (const [key, h] of holders) {
    const v = valueOf(h.f);
    const isProgram = v === program || (v instanceof Ref && program instanceof Ref && v.id === program.id);
    if (isProgram) names.set(key, { name: call('code'), open: true, f: h.f });
    else if (h.open)
      names.set(key, {
        name: call(`mem${[...names.values()].filter((n) => n.open && !n.program).length || ''}`),
        open: true,
        f: h.f,
      });
    else names.set(key, { name: call(stacks.has(key) ? 's' : 'r'), open: false, f: h.f });
  }
  let n = 0;
  for (const [name, f] of scalars)
    if (!holders.has(str(f)))
      names.set(str(f), { name: name.startsWith('t') ? name : call(`v${n++}`), scalar: true, f });
  return names;
}

function printer(names) {
  const own = {
    variable: (name) => names.get(str(['var', name]))?.name ?? name,
    cell: (g) => {
      const h = names.get(str(g[1]));
      return h && !h.open ? `${h.name}${g[2][1]}` : null;
    },
  };
  const show = (f, outer) => text(written(f), own, outer);
  const statement = (s) => {
    if (s.push) return `${show(s.push, 20)}.push(${show(s.f)});`;
    if (s.to[0] === 'unused') return `${show(s.f)};`;
    const [op, a, b] = written(s.f);
    const short = /^(\+|-|\*|\/|%|\||\^|&|<<|>>>?)$/.test(op) && same(a, s.to);
    if (short)
      return op === '+' && isNum(b) && b[1] < 0 ? `${show(s.to)} -= ${-b[1]};` : `${show(s.to)} ${op}= ${show(b)};`;
    return `${show(s.to)} = ${show(s.f)};`;
  };
  return { show, statement };
}

// `a[a.length] = x; a.length = a.length + 1` is a.push(x).
function pushes(body) {
  const out = [];
  for (const s of body) {
    const last = out.at(-1);
    const length =
      s.to[0] === 'cell' && s.to[2][1] === 'length' && s.f[0] === '+' && same(s.f[1], s.to) && s.f[2][1] === 1;
    if (length && last?.to?.[0] === 'cell' && same(last.to[1], s.to[1]) && same(last.to[2], s.to))
      out[out.length - 1] = { ...last, push: s.to[1] };
    else out.push(s);
  }
  return out;
}

export function decompile(lifted, explained, { run: index = 0 } = {}) {
  const { found, initial, entry, pointers, run } = instructionsOf(lifted, explained, index);
  // A stack can only be written as variables if its height is the same each time an instruction runs.
  const nodes = [...found.values()];
  const fixed = pointers.filter((p) =>
    nodes.every((n) => n.pointers.get(p).size === 1 && ![...n.pointers.get(p)].includes(UNKNOWN)),
  );
  let helpers = 0;
  const helper = () => ['var', `t${helpers++}`];
  const instructions = nodes.map((n) => blockOf(n, fixed));
  let blocks = instructions.flatMap((b) => asBlocks(b, helper));
  // Addresses that no step reached.
  const here = new Set(blocks.map((b) => b.id));
  const missing = new Set(blocks.flatMap((b) => endsOf(b.end)).map((e) => e.go).filter((go) => go !== undefined && !here.has(go))); // prettier-ignore
  for (const id of missing) blocks.push({ id, pc: Number(id), body: [], end: { stop: `never ran: ${id}` } });
  blocks = join(blocks, entry);
  const names = namesFor(blocks, run.memory, initial, fixed);
  const scalars = (p) => p[0] === 'var' || names.get(str(p[1]))?.open === false;
  for (let n = 0; n < 200 && propagate(blocks, scalars); n++);
  for (const b of blocks) b.body = pushes(b.body);
  const tree = structure(blocks, entry);
  const { show, statement } = printer(names);
  const lines = [];
  write(tree, 1, lines, { show, statement, names: labels(tree) });

  // What the program finds when it starts.
  const starts = [];
  const params = [];
  const shown = new Set(lines.flatMap((l) => l.text.match(/[A-Za-z_$][\w$]*/g) ?? []));
  for (const { name, open, scalar, f } of names.values()) {
    if (open) {
      if (shown.has(name)) params.push({ name, value: evaluate(f, initial.at({ program: run.memory })) });
    } else if (scalar) {
      if (shown.has(name)) starts.push([name, initial.variables.get(f[1])]);
    } else {
      const value = evaluate(f, initial.at({ program: run.memory }));
      const keys = [...shown].map((w) => new RegExp(`^${name}(\\d+)$`).exec(w)?.[1]).filter(Boolean);
      for (const k of keys.sort((a, b) => a - b)) starts.push([`${name}${k}`, initial.cells.get(`${value?.id}.${k}`)]);
    }
  }
  const known = (v) => v !== undefined && !(v instanceof Ref) && typeof v !== 'symbol';
  const head = starts.map(([name, v]) => (known(v) ? `${name} = ${text(num(v))}` : name));
  const code = [
    `function vm(${params.map((p) => p.name).join(', ')}) {`,
    ...(head.length ? [`  let ${head.join(', ')};`] : []),
    ...lines.map((l) => l.text),
    '}',
  ].join('\n');
  return {
    code,
    lines,
    params,
    initial,
    listing: listing(instructions, found, names),
    missing: [...missing],
    stacks: fixed.length,
  };
}

function labels(tree) {
  const out = new Map();
  const see = (list) => {
    for (const s of list) {
      if (s.label !== undefined && !out.has(s.label)) out.set(s.label, `L${out.size + 1}`);
      for (const inner of [s.yes, s.no, s.loop, s.block, ...(s.cases ?? []).map((c) => c.list)]) if (inner) see(inner);
    }
  };
  see(tree);
  return out;
}

// `inner`: the loop that a plain `break` or `continue` means.
function write(list, depth, out, to, inner = null) {
  const put = (t, pc) => out.push({ text: '  '.repeat(depth) + t, pc });
  const named = (kind, label) => {
    const own = inner && (kind === 'break' ? inner.breaks : inner.continues) === label;
    put(own ? `${kind};` : `${kind} ${to.names.get(label)};`);
  };
  for (const s of list) {
    if (s.plain) put(to.statement(s.plain), s.plain.pc);
    else if (s.returns) put(`return ${to.show(s.returns)};`);
    else if (s.stop !== undefined) put(`return stopped(${str(s.stop)});`);
    else if (s.leave !== undefined) named('break', s.leave);
    else if (s.again !== undefined) named('continue', s.again);
    else if (s.choose !== undefined) {
      put(`at = ${str(s.choose)};`);
      put('continue;');
    } else if (s.cases) {
      put(`for (let at = ${str(s.entry)}; ; ) {`);
      put('  switch (at) {');
      for (const c of s.cases) {
        put(`    case ${str(c.id)}:`);
        write(c.list, depth + 3, out, to, null);
      }
      put('  }');
      put('}');
    } else if (s.test) {
      put(`if (${to.show(s.test)}) {`);
      write(s.yes, depth + 1, out, to, inner);
      for (let no = s.no; no.length;) {
        if (no.length === 1 && no[0].test) {
          put(`} else if (${to.show(no[0].test)}) {`);
          write(no[0].yes, depth + 1, out, to, inner);
          no = no[0].no;
        } else {
          put('} else {');
          write(no, depth + 1, out, to, inner);
          no = [];
        }
      }
      put('}');
    } else if (s.loop) {
      const mine = { breaks: s.label, continues: s.label };
      const start = out.length;
      const head = s.until ? 'do {' : `while (${s.while ? to.show(s.while) : 'true'}) {`;
      put(head);
      write(s.loop, depth + 1, out, to, mine);
      put(s.until ? `} while (${to.show(s.until)});` : '}');
      const label = to.names.get(s.label);
      if (out.slice(start).some((l) => new RegExp(`(break|continue) ${label};`).test(l.text)))
        out[start].text = `${'  '.repeat(depth)}${label}: ${head}`;
    } else if (s.block) {
      put(`${to.names.get(s.label)}: {`);
      write(s.block, depth + 1, out, to, inner);
      put('}');
    }
  }
}

// Address, opcode, operands and what it does, one line for each instruction that ran.
function listing(instructions, found, names) {
  const { show, statement } = printer(names);
  const rows = [];
  for (const b of instructions) {
    const n = found.get(b.id);
    const ways = b.ways.map((w) => {
      const when = w.conditions.map(([f, answer]) => show(answer ? f : ['!', f])).join(' && ');
      const does = w.effects.map(statement).join(' ');
      const go = w.end.returns
        ? `return ${show(w.end.returns)}`
        : w.end.go !== undefined
          ? `-> ${w.end.go}`
          : w.end.stop;
      return { when, does, go, ran: w.seen, calls: w.calls.map((f) => show(f)) };
    });
    rows.push({
      id: b.id,
      pc: b.pc,
      at: n.at,
      opcode: n.opcode,
      operands: [...n.operands.values()],
      count: n.count,
      ways,
    });
  }
  return rows.sort((a, b) => a.pc - b.pc || (a.id < b.id ? -1 : 1));
}
