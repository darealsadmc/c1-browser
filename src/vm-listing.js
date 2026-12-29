// How a VM is written down for a person: values, the ways through a handler, and what a handler read and wrote. All
// texts can hold what a page wrote.
import { isExplained } from './explain.js';
import { UNKNOWN } from './formula.js';
import { isCode, Ref } from './shadow.js';

const EXAMPLES = 3;
const LONG = 60;

const cut = (s) => (s.length > LONG ? `${s.slice(0, LONG)}...` : s);
export function valueText(v) {
  if (v instanceof Ref) return v.what === 'text' ? cut(JSON.stringify(v.about)) : `<${`${v.what} ${v.about}`.trim()}>`;
  if (v === UNKNOWN || typeof v === 'symbol') return '?';
  return cut(typeof v === 'string' ? JSON.stringify(v) : String(v));
}
export const joined = (list, by) => list.filter(Boolean).join(by);

// One way through a handler as a line: "4x when r[a] < 9: r[b] = 1; -> pc+3".
export function wayText(w, { show, statement }) {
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

// What a place in memory is called: "r[3]" for the cell of a list that has a name.
export function placeNames({ names, initial }, program) {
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
export function examplesOf(vm, opcode, nameOf) {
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
export function makingsOf({ lifted }) {
  const out = new Map();
  for (const m of lifted.made) {
    const next = lifted.steps.find((s) => s.opcode === m.opcode && s.at >= m.at);
    if (!next) continue;
    if (!out.has(next.kind)) out.set(next.kind, []);
    out.get(next.kind).push(m);
  }
  return out;
}
export const makingText = ({ at, by, during, text }) =>
  `at V8 step ${at}, during opcode ${during.opcode} at ${during.pc}, by ${by.name || 'a function'} in script ${by.script}${text ? `: ${text.slice(0, 500)}` : ''}`; // prettier-ignore
