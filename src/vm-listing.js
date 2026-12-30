// How a VM is written down for a person, on the command line and in the VM view: values, the program and the opcodes as
// rows, and what a handler read and wrote. All texts can hold what a page wrote.
import { printer } from './decompile.js';
import { isExplained } from './explain.js';
import { numberText, UNKNOWN, walk } from './formula.js';
import { opcodeTable } from './operands.js';
import { isCode, Ref } from './shadow.js';

const EXAMPLES = 3;
const LONG = 60;

const cut = (s) => (s.length > LONG ? `${s.slice(0, LONG)}...` : s);
export function valueText(v) {
  if (v instanceof Ref) return v.what === 'text' ? cut(JSON.stringify(v.about)) : `<${`${v.what} ${v.about}`.trim()}>`;
  if (v === UNKNOWN || typeof v === 'symbol') return '?';
  return cut(typeof v === 'string' ? JSON.stringify(v) : String(v));
}
const joined = (list, by) => list.filter(Boolean).join(by);

// One way through a handler as a line: "4x when r[a] < 9: r[b] = 1; -> pc+3".
function wayText(w, { show, statement }) {
  if (!isExplained(w)) return `${w.count}x not explained`;
  const when = [...w.chosen, ...w.conditions].map(([f, answer]) => show(answer ? f : ['!', f])).join(' && ');
  const called = new Set();
  const inline = (f) => {
    if (!Array.isArray(f)) return f;
    if (f[0] === 'result' && w.calls[f[1]]) {
      called.add(f[1]);
      return inline(w.calls[f[1]].f);
    }
    return f.map(inline);
  };
  const does = w.effects.map((e) => statement({ to: e.target ? ['cell', ...e.target.map(inline)] : ['var', e.place], f: inline(e.f) })); // prettier-ignore
  const go = w.ends?.returns ? `return ${show(inline(w.ends.returns))}` : w.next ? `-> ${show(inline(w.next))}` : '';
  const loop = typeof w.ends === 'string' ? 'goes on in a loop of the handler' : '';
  const calls = w.calls.filter((_, n) => !called.has(n)).map((c) => `${show(c.f)};`);
  const only = w.assumes.map(([f, answer]) => show(answer ? f : ['!', f])).join(' && ');
  const at = w.at === 'start' ? '' : 'in a loop, ';
  return joined(
    [
      `${w.count}x ${at}${when && `when ${when}: `}`.trim(),
      ...calls,
      ...does,
      go,
      loop,
      only && `(only seen with ${only})`,
      w.open && `(${w.open} steps could not be checked)`,
    ],
    ' ',
  );
}

// The same without how often and when.
const effectText = (w, says) =>
  wayText({ ...w, chosen: [], conditions: [], assumes: [], open: 0 }, says).replace(/^\d+x /, '');

// What a place in memory is called: "r[3]" for the cell of a list that has a name.
function placeNames({ names, initial }, program) {
  const holders = new Map();
  for (const { name, f } of names.values()) {
    const v = f[0] === 'object' ? initial.things.get(f[1]) : initial.variables.get(f[1]);
    if (v instanceof Ref) holders.set(String(v.id), name);
  }
  if (program instanceof Ref) holders.set(String(program.id), 'program');
  return (place) => {
    const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
    if (id !== undefined) return `${holders.get(id) ?? `#${id}`}[${key}]`;
    return names.get(JSON.stringify(['var', place]))?.name ?? place;
  };
}
// What steps of an opcode without a formula read and wrote, as it was.
function examplesOf(vm, opcode, nameOf) {
  const steps = vm.lifted.steps.filter((s) => s.kind === opcode).slice(0, EXAMPLES);
  // Not what belongs to every step: the handler that was picked, lists by themselves, scratch paper of the interpreter.
  const matters = ([place, v]) => {
    if (!place || isCode(v)) return false;
    return /^\d+\./.test(place) || (vm.explained.state.has(place) && !(v instanceof Ref));
  };
  const pairs = (list) =>
    list
      .filter(matters)
      .map(([place, v]) => `${nameOf(place)} = ${valueText(v)}`)
      .join(', ');
  return steps.map((s) => {
    const read = pairs(s.stretches.flatMap((x) => [...x.reads]));
    const wrote = pairs(s.stretches.flatMap((x) => x.effects.map((e) => [e.place, e.v])));
    return `at ${s.pc}: read ${read || 'nothing'}; wrote ${wrote || 'nothing'}; -> ${s.next ?? 'the end'}`;
  });
}

// When and by what a handler was made while the VM ran: Map opcode -> the makings of that version of it.
function makingsOf({ lifted }) {
  const out = new Map();
  for (const m of lifted.made) {
    const next = lifted.steps.find((s) => s.opcode === m.opcode && s.at >= m.at);
    if (!next) continue;
    if (!out.has(next.kind)) out.set(next.kind, []);
    out.get(next.kind).push(m);
  }
  return out;
}
const makingText = ({ at, by, during, text }) =>
  `at V8 step ${at}, during opcode ${during.opcode} at ${during.pc}, by ${by.name || 'a function'} in script ${by.script}${text ? `: ${text.slice(0, 500)}` : ''}`; // prettier-ignore

// ---- The program and the opcodes
function wayOf({ when, calls, does, go, ran }) {
  const parts = [when && `when ${when}:`, ...calls.map((c) => `${c};`), does, go, !ran && '(never ran)'];
  return parts.filter(Boolean).join(' ');
}

// Without the conditions if every way that ran does the same, as with a check of the interpreter that never failed.
function shortOf(ways) {
  const own = ways.filter((w) => w.ran).map((w) => wayOf({ ...w, when: '' }));
  return ways.every((w) => w.ran) && new Set(own).size === 1 ? own[0] : ways.map(wayOf).join(' | ');
}

// The number that picked the handler is no operand for a person.
const isOpcode = (key) => ['["op",0]', '["opcode"]'].includes(key);
// What the operands of an opcode are for: Map letter -> 'cell' for the place in a list, 'address' for where it goes on.
function placesOf({ ways }) {
  const out = new Map();
  for (const w of ways) {
    const cells = w.effects.filter((e) => e.target).map((e) => ['cell', ...e.target]);
    const all = [...w.conditions.map(([f]) => f), ...w.effects.map((e) => e.f), ...cells, ...w.calls.map((c) => c.f)];
    if (w.ends?.returns) all.push(w.ends.returns);
    for (const f of all.flatMap((g) => [...walk(g)]))
      if (f[0] === 'cell' && f[2][0] === 'operand') out.set(f[2][1], 'cell');
    if (w.next?.[0] === 'operand') out.set(w.next[1], 'address');
  }
  return out;
}
// An operand as what it stands for: `r254`, `-> 50`, or the constant.
function givenText(v, place, { does, own }) {
  if (place === 'address') return `-> ${valueText(v)}`;
  if (place !== 'cell') return typeof v === 'number' ? numberText(v) : valueText(v);
  const name = own.find((n) => new RegExp(`(?<![\\w$])${n}${v}(?!\\w)`).test(does));
  return name ? `${name}${v}` : `[${valueText(v)}]`;
}

// The rows of one run: [{ id, pc, opcode, operands, given, does, short, count, explained, open, isRead, next }].
// Runs count from 1.
//   id        the address, with its version if the code there changed
//   operands  by the letters that opcodeRows() uses, given: the same as what they stand for
//   short     the same as `does` without the conditions, if all ways do the same
//   open      what was not worked out, see src/open-parts.js
//   isRead    it is explained and has nothing open
//   next      where it goes on: [{ to, when, ran, call }], to: the id of a row, call: a function it calls before
export function listingRows(vm, run, other) {
  const table = opcodeTable(vm.explained);
  const letters = new Map(table.map((o) => [o.opcode, o.letters]));
  const places = new Map(table.map((o) => [o.opcode, placesOf(o)]));
  const { listing, names: called } = vm.code(run, other);
  const own = [...called.values()].filter((n) => n.kind === 'own').map((n) => n.name);
  return listing.map(({ id, pc, opcode, operands, explained, ways, goes, count }) => {
    const names = letters.get(opcode);
    const used = [...operands].filter(([key]) => names.has(key));
    const open = [...new Set(ways.flatMap((w) => w.open))];
    const does = explained ? ways.map(wayOf).join(' | ') : `not explained -> ${goes.join(' or ') || 'the end'}`;
    return {
      id,
      pc,
      opcode: String(opcode),
      operands: used.map(([key, v]) => `${names.get(key)}=${valueText(v)}`).join(' '),
      given: used
        .filter(([key, v]) => !isOpcode(key) && valueText(v) !== '?')
        .map(([key, v]) => givenText(v, places.get(opcode)?.get(names.get(key)), { does, own })),
      does,
      short: explained ? shortOf(ways) : does,
      count,
      explained: !!explained,
      open,
      isRead: !!explained && !open.length,
      next: explained
        ? ways.filter((w) => w.next.to !== undefined).map((w) => ({ ...w.next, when: w.when, ran: !!w.ran }))
        : goes.map((to) => ({ to: String(to), when: '', ran: true })),
    };
  });
}

// The opcodes, or one of them: [{ opcode, count, explained, open, isRead, operands, ways, seen, made }].
//   explained  its formulas predict all its steps
//   isRead     its instructions can be read too, and `open` is what is missing for that
//   operands   how many it has
//   ways       a line for each way through its handler
//   does       what they do, without how often and when
//   seen       what its first steps read and wrote, if nothing explains it
//   made       when and by what its handler was made while the VM ran
export function opcodeRows(vm, run, other, opcode) {
  const code = vm.code(run, other);
  const says = printer(code.names);
  const makings = makingsOf(vm);
  const nameOf = placeNames(code, vm.lifted.runs[run - 1].memory);
  // 9 is also 9'1, the same number after its handler was replaced. A handler can have a name instead of a number.
  const isAsked = (o) => o.opcode === opcode || String(o.opcode).replace(/'\d+$/, '') === String(opcode);
  const all = opcodeTable(vm.explained).filter((o) => opcode === undefined || isAsked(o));
  const rows = Map.groupBy(listingRows(vm, run, other), (r) => r.opcode);
  const openIn = (o) => [...new Set((rows.get(String(o.opcode)) ?? []).flatMap((r) => r.open))];
  return all.map((o) => ({
    opcode: o.opcode,
    count: o.count,
    explained: o.explained,
    open: openIn(o),
    isRead: o.explained && !openIn(o).length,
    operands: o.letters.size,
    ways: o.ways.map((w) => wayText(w, says)),
    does: o.ways.map((w) => effectText(w, says)).join(' | '),
    ...(!o.explained && { seen: examplesOf(vm, o.opcode, nameOf) }),
    ...(makings.has(o.opcode) && { made: makings.get(o.opcode).map(makingText) }),
  }));
}
