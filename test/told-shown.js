// What C1 shows of a program in JavaScript, as `shown` in core/src/bin/c1-compare/shown.rs writes it.
import { decompile } from '../src/decompile.js';
import { opcodeTable } from '../src/operands.js';
import { scriptOf } from '../src/peel.js';
import { purposeOf } from '../src/purpose.js';
import { shapesOf } from '../src/same-handlers.js';
import { test as testOn } from '../src/verdicts.js';
import { blocksOf } from '../src/vm-blocks.js';
import { listingRows, opcodeRows, valueText } from '../src/vm-listing.js';

const MOST_RUNS = 3;
const str = JSON.stringify;
/** How much was compared, by what it is */
export const SEEN = {};
const add = (name, n = 1) => (SEEN[name] = (SEEN[name] ?? 0) + Number(n));

/** The runs that no other one started */
export const topsOf = ({ runs }) => runs.flatMap((run, n) => (run.parent ? [] : [n])).slice(0, MOST_RUNS);
/** How often a step at one address was followed by one at another */
export const followedIn = ({ steps }) => {
  const all = new Map();
  for (const [n, { pc }] of steps.entries()) {
    const to = steps[n + 1]?.pc;
    if (to === undefined) break;
    const key = `${pc} ${to}`;
    if (!all.has(key)) all.set(key, [pc, to, 0]);
    all.get(key)[2]++;
  }
  return [...all.values()];
};
// What the code around it sent: whether it is sure of each, and whether it was followed to the end
const AROUND = [
  [[], [], false],
  [[true, false], [], false],
  [[false], [true], false],
  [[], [false], true],
  [[], [], true],
];
export const aroundOf = ({ steps }) => AROUND[steps.length % AROUND.length];
// Everything of the code but what only the decompiler itself needs
const codeOf = (p, globals) => ({
  code: p.code,
  lines: p.lines.map(({ text, pc, pcs, about }) => ({ text, pc, ...(pcs?.length && { pcs: [...pcs] }), about })),
  isInterpreter: p.isInterpreter,
  algorithms: p.algorithms.map(({ name, sure, found, missing, changed, compared, notCompared, pc }) => ({
    ...{ name, sure, found, missing, changed, compared },
    ...(notCompared?.length && { notCompared }),
    pc,
  })),
  params: p.params.map(({ name, value }) => ({ name, value: valueText(value) })),
  ...{ missing: p.missing, assumed: p.assumed, rests: p.rests, leftOut: p.leftOut, functions: p.functions },
  listing: p.listing.map(({ id, pc, opcode, count, explained }) => ({ id, pc, opcode, count, explained })),
  ...(p.isInterpreter && { inner: scriptOf(p, globals) }),
});
/** `others`: recordings that were lifted with the names of this one. `inCode`: those that the code is made with */
export function shownOf(lifted, explained, others, inCode = []) {
  const tested = [...testOn(explained, lifted, others).values()];
  const followed = followedIn(lifted).map(([from, to, n]) => ({ from, to, n }));
  const [sent, kept, ended] = aroundOf(lifted);
  const sure = (all) => all.map((isSure) => ({ isSure }));
  const runs = topsOf(lifted).map((run) => {
    const code = decompile(lifted, explained, { run, others: inCode });
    const vm = { lifted, explained, code: () => code };
    const rows = listingRows(vm, run + 1);
    const first = lifted.steps.find((s) => s.run === run)?.pc;
    const graph = blocksOf(rows, rows.find((r) => r.pc === first)?.id, followed);
    const around = { sent: sure(sent), kept: sure(kept), ended };
    const { purpose, reasons, uses } = purposeOf(lifted, code.algorithms, () => around);
    const opcodes = opcodeRows(vm, run + 1);
    add('runs');
    add('rows', rows.length);
    add('open', rows.filter((r) => r.open.length).length);
    add('not explained', rows.filter((r) => !r.explained).length);
    add('blocks', graph.blocks.length);
    add('opcodes', opcodes.length);
    add('seen', opcodes.filter((o) => o.seen).length);
    add('made', opcodes.filter((o) => o.made).length);
    add(purpose);
    return {
      code: codeOf(code, lifted.globals),
      script: scriptOf(code, lifted.globals),
      rows,
      graph,
      opcodes,
      purpose: { purpose, reasons, uses },
    };
  });
  for (const t of tested) for (const { verdict } of t.examples) add(verdict);
  add('cases', tested.reduce((sum, t) => sum + t.cases, 0)); // prettier-ignore
  const table = opcodeTable(explained);
  const shapes = shapesOf(table);
  add('shapes', Object.keys(shapes).length);
  return { tested, runs, shapes: str({ opcodes: table.map((o) => String(o.opcode)), shapes }) };
}
