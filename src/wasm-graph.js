// The graphs of a WebAssembly module: how the blocks of one function follow each other, and which function calls which.
import { readBody } from './wasm-body.js';
import { signatureOf } from './wasm-names.js';

const JUMPS = new Set(['br', 'br_table', 'return', 'unreachable', 'return_call', 'return_call_indirect', 'throw']);
const OPENS = new Set(['block', 'loop', 'if']);

// { blocks: [{ from, to, count: instructions, next: [{ to, when }] }], dead: instructions in blocks nobody reaches }.
// A block is named by the byte where it begins, `end` is where the function ends. `when` is `true`, `false`, a number
// of a br_table, `other`, or nothing for the only way.
export function flowOf(m, f) {
  const code = readBody(m, f);
  const after = new Map(code.map((i, n) => [i.at, code[n + 1]?.at ?? null]));
  // Where each block that is opened ends, and the else of each if.
  const ends = new Map();
  const elses = new Map();
  const open = [];
  for (const i of code) {
    if (OPENS.has(i.op)) open.push(i);
    else if (i.op === 'else') elses.set(open.at(-1).at, i);
    else if (/^(try|catch|delegate)/.test(i.op)) throw new Error(`Exceptions at byte 0x${i.at.toString(16)}`);
    else if (i.op === 'end' && open.length) ends.set(open.pop().at, i);
  }
  const frames = [];
  const jumps = new Map(); // Instruction -> ways to go on
  const target = (depth) => {
    const frame = frames[frames.length - 1 - depth];
    if (!frame) return 'end';
    return frame.op === 'loop' ? frame.end : after.get(ends.get(frame.at).at);
  };
  for (const i of code) {
    if (i.op === 'if') {
      const other = elses.get(i.at);
      const no = other ? other.end : after.get(ends.get(i.at).at);
      jumps.set(i.at, [{ to: i.end, when: 'true' }, { to: no, when: 'false' }]); // prettier-ignore
    }
    if (OPENS.has(i.op)) frames.push(i);
    // Whoever comes to an `else` from above has done the first part and goes behind the second.
    if (i.op === 'else') jumps.set(i.at, [{ to: after.get(ends.get(frames.at(-1).at).at) }]);
    if (i.op === 'end') frames.pop();
    if (i.op === 'br') jumps.set(i.at, [{ to: target(i.depth) }]);
    if (i.op === 'br_if') jumps.set(i.at, [{ to: target(i.depth), when: 'true' }, { to: i.end, when: 'false' }]); // prettier-ignore
    if (i.op === 'br_table') {
      const ways = i.depths.map((depth, n) => ({ to: target(depth), when: String(n) }));
      jumps.set(i.at, [...ways, { to: target(i.other), when: 'other' }]);
    }
    if (/^return/.test(i.op)) jumps.set(i.at, [{ to: 'end' }]);
    if (i.op === 'unreachable') jumps.set(i.at, []);
  }
  const starts = new Set([code[0].at, ...[...jumps.values()].flat().map((j) => j.to)]);
  const blocks = [];
  let block = null;
  for (const [n, i] of code.entries()) {
    if (!block || starts.has(i.at)) {
      if (block && !block.next) block.next = [{ to: i.at }];
      block = { from: i.at, to: i.end, count: 0, work: 0, next: null };
      blocks.push(block);
    }
    block.to = i.end;
    block.count++;
    if (!/^(end|else)$/.test(i.op)) block.work++;
    if (jumps.has(i.at)) block.next = jumps.get(i.at);
    if (n === code.length - 1) block.next ??= [{ to: 'end' }];
    if (JUMPS.has(i.op) || jumps.has(i.at)) block = null;
  }
  return reached(blocks);
}
function reached(blocks) {
  const at = new Map(blocks.map((b) => [b.from, b]));
  const seen = new Set();
  const open = [blocks[0]];
  while (open.length) {
    const b = open.pop();
    if (!b || seen.has(b)) continue;
    seen.add(b);
    for (const { to } of b.next) open.push(at.get(to));
  }
  const dead = blocks.filter((b) => !seen.has(b)).reduce((sum, b) => sum + b.work, 0);
  return { blocks: blocks.filter((b) => seen.has(b)).map(({ work: _, ...b }) => b), dead };
}

// { calls: [Map function -> [positions]] by function, callers: [Set] by function,
//   indirect: [[{ at, table, signature, possible: functions of the table that fit }]] by function,
//   tables: [{ functions: Map place -> function, isKnown }], roots: Map function -> why the outside can call it }.
// A table that is shared or changed while the program runs can hold more than is known.
export function callsOf(m) {
  const tables = m.tables.map((t) => ({ functions: new Map(), isKnown: !t.import && !t.isWide }));
  for (const { kind, index } of m.exports) if (kind === 'table') tables[index].isKnown = false;
  const only = (values) => (values?.length === 1 ? values[0] : null);
  for (const e of m.elements.filter((x) => x.use === 'active')) {
    const at = only(e.offset);
    if (at?.op !== 'i32.const') tables[e.table].isKnown = false;
    else e.values.forEach((v, n) => {
        if (only(v)?.op === 'ref.func') tables[e.table].functions.set(at.value + n, v[0].index);
      }); // prettier-ignore
  }
  const calls = m.functions.map(() => new Map());
  const callers = m.functions.map(() => new Set());
  const indirect = m.functions.map(() => []);
  const roots = new Map();
  for (const f of m.functions.filter((x) => !x.import)) {
    for (const i of readBody(m, f)) {
      if (i.op === 'call' || i.op === 'return_call') {
        const list = calls[f.index].get(i.index) ?? [];
        calls[f.index].set(i.index, [...list, i.at]);
        callers[i.index].add(f.index);
      } else if (/call_indirect$/.test(i.op))
        indirect[f.index].push({ at: i.at, table: i.table, type: m.types[i.type] });
      else if (/^table\.(set|grow|fill|copy|init)$/.test(i.op)) tables[i.table].isKnown = false;
      else if (i.op === 'ref.func') roots.set(i.index, 'its address is taken');
    }
  }
  const bySignature = tables.map((t) => Map.groupBy(new Set(t.functions.values()), (n) => signatureOf(m.functions[n])));
  for (const i of indirect.flat()) {
    i.signature = signatureOf(i.type);
    i.possible = bySignature[i.table]?.get(i.signature) ?? [];
    delete i.type;
  }
  for (const n of new Set(tables.flatMap((t) => [...t.functions.values()]))) roots.set(n, 'in a table');
  if (m.start !== null) roots.set(m.start, 'runs at the start');
  for (const { kind, index, name } of m.exports) if (kind === 'function') roots.set(index, `exported as ${name}`);
  return { calls, callers, indirect, tables, roots };
}

// Functions that nothing in the module and nobody outside can call.
export function unusedIn(m, { calls, indirect, roots, tables }) {
  const seen = new Set();
  const open = [...roots].filter(([, why]) => why !== 'in a table').map(([n]) => n);
  const isOpen = tables.some((t) => !t.isKnown);
  if (isOpen) open.push(...tables.flatMap((t) => [...t.functions.values()]));
  while (open.length) {
    const n = open.pop();
    if (seen.has(n)) continue;
    seen.add(n);
    open.push(...calls[n].keys(), ...indirect[n].flatMap((i) => i.possible));
  }
  return m.functions.filter((f) => !f.import && !seen.has(f.index)).map((f) => f.index);
}
