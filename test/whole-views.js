// What C1 shows of a VM, in JavaScript and in Rust: every answer of both has to be the same text.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { wholeQuestion } from '../src/core.js';
import { explain } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { instructionsIn } from '../src/payload.js';
import { stepsOf } from '../src/shadow.js';
import { stepOf } from '../src/vm-sent.js';
import { VmView } from '../src/vm-view.js';
import { programOf } from './core.js';

const STEPS = Number(process.env.C1_STEPS ?? 8); // That are asked about in each VM
const SLOTS = Number(process.env.C1_SLOTS ?? 8); // And values at each of these
const FIRST_BOX = 1e9; // What only the formulas have is numbered from there on, and not the same on both sides
const isBox = (slot) => /^#(\d+)/.exec(slot)?.[1] >= FIRST_BOX;

// One text after the other gets its place among those that are named. In numbers such as `1234567890` of a program
// nothing may change, so only what stands behind a sign of an object does.
const withoutBoxes = (json) => json.replace(/(#|"object":)[1-9]\d{9}(?!\d)/g, '$1box');

// instructionsIn() of src/payload.js is wrong where one run began inside of another, and knows no steps without
// formulas (#640). There stepOf() says it.
function ranIn(view, steps) {
  const { lifted, states } = view;
  if (lifted.steps.length === states.length && !lifted.runs.some((run) => run.parent))
    return [...instructionsIn(lifted, steps)].map(([run, all]) => [run, [...all]]);
  const ran = [...new Set(steps.map((at) => stepOf(view, at)))].filter((n) => n !== null).map((n) => states.step(n));
  return [...Map.groupBy(ran, ({ run }) => run + 1)].map(([run, all]) => [
    run,
    [...Map.groupBy(all, ({ pc }) => pc)].map(([pc, times]) => [pc, times.length]),
  ]);
}
function answerOf(view, [what, ...of]) {
  if (what === 'meta') {
    const { bytes, ...meta } = view.meta; // How much room it takes differs
    return meta;
  }
  if (what === 'step') return view.step(of[0], { open: of[1], after: of[2], cells: of[3] });
  if (what === 'going on') return of[0].map((at) => stepOf(view, at));
  if (what === 'address') return of[0] < view.states.length ? view.states.step(of[0]).pc : null;
  if (what === 'ran in') return ranIn(view, of[0]);
  if (what === 'value') return view.value(of[0], of[1], { after: of[2], limit: of[3] });
  return view[what](...of);
}
// null: src/vm-view.js cannot say what became of something that was stored under a symbol (#638).
const toldBy = (view, asked) => {
  try {
    return JSON.stringify(answerOf(view, asked));
  } catch (error) {
    if (asked[0] === 'uses' && error instanceof TypeError && /property 'key' of/.test(error.message)) return null;
    if (error instanceof TypeError || error instanceof RangeError) throw error;
    return JSON.stringify({ fault: error.message });
  }
};
// Spread over all steps, with values of every list and variable that was known at them
function questionsFor(view) {
  const { length } = view.states;
  const at = [...new Set(Array.from({ length: STEPS }, (_, n) => Math.floor((n * length) / STEPS)).concat(length - 1))];
  const asked = [['meta'], ['near', 0, 40], ['near', Math.max(0, length - 20), length + 5]];
  const until = view.states.step(length - 1).at * 1.02;
  const spread = Array.from({ length: 200 }, (_, n) => Math.floor((n * until) / 199));
  const ends = view.lifted.runs.flatMap((run) => [run.until, run.until + 1]).filter(Number.isInteger);
  asked.push(['going on', spread], ['ran in', spread], ['ran in', [...ends, ...spread, ...spread].reverse()]);
  asked.push(['ran in', []], ['address', length]);
  for (const [k, n] of at.entries()) {
    const { values } = view.step(n);
    const objects = values.flatMap(({ object }) => (object && object < FIRST_BOX ? [object] : []));
    asked.push(['address', n], ['step', n], ['step', n, objects.slice(0, 2), 1, 3]);
    asked.push(['changes', n, 'last'], ['changes', n, 'here'], ['changes', n, at[(k + 3) % at.length]]);
    const slots = values.flatMap(({ slot, name, cells }) =>
      cells ? cells.map(({ key }, j) => (j % 2 ? `${name}[${key}]` : `${slot}.${key}`)) : [slot],
    );
    const known = slots.filter((slot) => !isBox(slot));
    const some = known.filter((_, j) => (j + k) % Math.max(1, Math.floor(known.length / SLOTS)) === 0);
    for (const slot of some.slice(0, SLOTS)) asked.push(['value', slot, n], ['origin', slot, n], ['uses', slot, n]);
    asked.push(['origin', 'argument1', n], ['value', values.at(-1)?.slot ?? '#1', n], ['value', 'no such value', n]);
  }
  return asked.filter((one) => !one.some((part) => part === undefined));
}
/**
 * How many answers were the same, and those that differ: { same, differs: [[question, mine, other]], bySymbol }.
 * `bySymbol`: what only Rust could answer. null if there is no VM in the trace.
 * `choicesOf(view)`: [[slot, role]] of a person. `formulas`: only so many steps get some
 */
export function bothViews(records, { choicesOf = () => [], ...how } = {}) {
  const dispatch = findDispatch(records);
  const lifted = dispatch && lift(records, { dispatch, ...how });
  if (!lifted?.steps.length) return null;
  const explained = explain(lifted);
  const plain = new VmView(lifted, explained);
  const choices = choicesOf(plain);
  const view = choices.length ? new VmView(lifted, explained, { choices: new Map(choices) }) : plain;
  const asked = questionsFor(view);
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-views-'));
  try {
    const [question, steps, lines] = ['question', 'steps', 'lines'].map((name) => path.join(folder, name));
    writeFileSync(question, wholeQuestion(records, how));
    writeFileSync(steps, stepsOf(records));
    writeFileSync(lines, JSON.stringify({ question, steps, asked, choices }));
    const out = execFileSync(programOf('c1-compare'), ['view', lines], {
      encoding: 'utf8',
      maxBuffer: 1 << 29,
      env: { ...process.env, RUST_BACKTRACE: '1' },
      stdio: ['ignore', 'pipe', process.env.C1_ERR ? 'inherit' : 'pipe'],
    });
    const others = out.trimEnd().split('\n');
    const all = asked.map((one, n) => [one, toldBy(view, one), others[n] ?? '']);
    const pairs = all.filter(([, mine]) => mine !== null).map(([one, ...both]) => [one, ...both.map(withoutBoxes)]);
    const differs = pairs.filter(([, mine, other]) => mine !== other);
    const bySymbol = all.filter(([, mine]) => mine === null).map(([, , other]) => other);
    return { same: pairs.length - differs.length, differs, bySymbol };
  } finally {
    if (!process.env.C1_KEEP) rmSync(folder, { recursive: true });
  }
}
/** The first place at which two texts differ, with what is around it */
export function firstDifference([asked, mine, other]) {
  let at = 0;
  while (mine[at] === other[at]) at++;
  const around = (text) => text.slice(Math.max(0, at - 120), at + 160);
  return `${JSON.stringify(asked)}\n  mine:  ${around(mine)}\n  other: ${around(other)}`;
}
