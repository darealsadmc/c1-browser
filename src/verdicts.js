// Tests the explanation of a VM on another recording of it: other input, or a run in which something was changed. The
// formulas have to predict every step of it. Only steps with values that the first recording did not have count as
// cases, because the formulas were made from the others.
import { after, endKey, isMet, Memory, momentOf, predicts } from './explain.js';
import { evaluate, walk } from './formula.js';
import { Ref } from './shadow.js';

const LEAVES = new Set(['op', 'at', 'next', 'var', 'cell', 'char', 'result', 'opcode', 'here']);
const EXAMPLES = 5;

const leavesOf = new WeakMap(); // Shape -> the formulas of what it reads
function inputsOf(shape) {
  if (!leavesOf.has(shape)) {
    const formulas = [
      ...shape.conditions.map(([f]) => f),
      ...shape.effects.flatMap((e) => [e.f, ...(e.target ?? [])]),
      ...shape.calls.map((c) => c.f),
      ...[shape.next, shape.ends?.returns].filter(Boolean),
    ];
    const all = formulas.flatMap((f) => [...walk(f)]).filter(([op]) => LEAVES.has(op));
    leavesOf.set(shape, [...new Map(all.map((f) => [JSON.stringify(f), f])).values()]);
  }
  return leavesOf.get(shape);
}
const spell = (v) => (v instanceof Ref ? `<${v.what}>` : typeof v === 'string' ? JSON.stringify(v) : String(v));

// The way of the explanation that a stretch went, or why there is none.
function wayFor(explained, step, s, at) {
  const opcode = explained.opcodes.get(step.opcode);
  if (!opcode) return { unseen: 'this opcode never ran before' };
  const ending = endKey(s.ends);
  const ways = (opcode.blocks.get(s.at) ?? []).filter((w) => w.path === s.path && w.ending === ending);
  if (!ways.length) return { unseen: 'the handler never went this way before' };
  const way = ways.find((w) => [...w.split, ...w.assumes].every((c) => isMet(c, at)));
  if (!way) return { unseen: 'operands name the same place, or no longer do' };
  return way.proven ? { way } : { unexplained: true };
}

// Goes through a recording and tells of each step: { step, verdict, case, why }. `verdict` is passed, refuted, unseen,
// open (something could not be worked out) or unexplained; `case` is text that is the same for steps with equal inputs.
function* judge(explained, lifted) {
  let memory = null;
  let run = -1;
  for (const step of lifted.steps) {
    if (step.run !== run) memory = new Memory(lifted.runs[(run = step.run)].things);
    const inputs = [];
    let verdict = 'passed';
    let why;
    for (const s of step.stretches) {
      memory.found(s.reads);
      const moment = momentOf(lifted, step, s, memory, explained);
      const at = { ...moment.at, next: step.next };
      const { way, unseen, unexplained } = wayFor(explained, step, s, at);
      if (way) {
        inputs.push(s.at, ...inputsOf(way.shape).map((f) => spell(evaluate(f, at))));
        const said = predicts(way.shape, moment, s, step);
        if (said === false) verdict = 'refuted';
        else if (said === null && verdict === 'passed') verdict = 'open';
      } else if (verdict !== 'refuted') {
        verdict = unexplained ? 'unexplained' : 'unseen';
        why = unseen;
      }
      after(lifted, step, s, memory, explained);
    }
    yield { step, verdict, case: inputs.join(' '), why };
  }
}

// `others` are recordings lifted with `like: lifted`. Gives Map opcode -> { opcode, verdict, cases, repeated, refuted,
// unseen, open, examples }: `cases` counts different inputs that were tested, `repeated` steps that said nothing new.
export function test(explained, lifted, others) {
  const known = new Set();
  const keyOf = (j) => `${j.step.opcode} ${j.case}`;
  for (const j of judge(explained, lifted)) known.add(keyOf(j));
  const all = new Map();
  const entry = (opcode) => {
    if (!all.has(opcode))
      all.set(opcode, { opcode, cases: 0, repeated: 0, refuted: 0, unseen: 0, open: 0, unexplained: 0, examples: [] });
    return all.get(opcode);
  };
  for (const opcode of explained.opcodes.keys()) entry(opcode);
  for (const [n, other] of others.entries()) {
    for (const j of judge(explained, other)) {
      const e = entry(j.step.opcode);
      if (j.verdict === 'passed') {
        if (known.has(keyOf(j))) e.repeated++;
        else e.cases++;
        known.add(keyOf(j));
        continue;
      }
      e[j.verdict]++;
      const { pc, at } = j.step;
      if (e.examples.length < EXAMPLES) e.examples.push({ recording: n, pc, step: at, verdict: j.verdict, why: j.why });
    }
  }
  for (const e of all.values()) e.verdict = verdictOf(e, explained.opcodes.get(e.opcode));
  return all;
}
function verdictOf({ cases, refuted, unseen }, opcode) {
  if (!opcode) return 'not explained: it only ran in the other recording';
  if (!opcode.explained) return 'not explained';
  if (refuted) return `refuted in ${refuted} steps`;
  const more = unseen ? `, ${unseen} steps went a way that is not explained` : '';
  return cases ? `passed ${cases} ${cases === 1 ? 'case' : 'cases'}${more}` : `untested${more}`;
}
