// Whole lifts, in JavaScript and in Rust: from the trace of a script to what each instruction of its VM did.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { liftQuestion } from '../src/core.js';
import { decodersOf } from '../src/decoders.js';
import { findDispatch, lift } from '../src/lift.js';
import { stepsOf } from '../src/shadow.js';
import { programOf } from './core.js';
import { beforeOf } from './told-before.js';
import { liftOf, valueOf } from './told-lifts.js';

// What has no order
const SETS =
  'code arrays plain copied handlers listed sites names spoken globals originals own workedOut constants unsaid said named ahead known reads began aside evaluated addressed variables lists views places objects programs kinds collections unseen'.split(
    ' ',
  );
/** With everything in an order that does not depend on who found it first */
export function inOrder(v) {
  if (Array.isArray(v)) return v.map(inOrder);
  if (!v || typeof v !== 'object') return v;
  // The steps first: when they differ, all else does too
  const all = Object.keys(v).sort((a, b) => (b === 'steps') - (a === 'steps') || (a < b ? -1 : 1));
  const sorted = (name) => {
    const one = inOrder(v[name]);
    return one && SETS.includes(name) ? one.map((entry) => JSON.stringify(entry)).sort() : one;
  };
  return Object.fromEntries(all.map((name) => [name, sorted(name)]));
}
/** The first places at which two lifts differ, as [path, mine, other] */
export function differences(a, b, most = 5, at = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const isBoth = a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b);
  if (!isBoth) return [[at, a, b]];
  const found = [];
  if (Array.isArray(a) && a.length !== b.length) {
    const only = (those, others) => {
      const known = new Set(others.map((one) => JSON.stringify(one)));
      return those.filter((one) => !known.has(JSON.stringify(one)));
    };
    found.push([`only in one of ${at}`, only(a, b), only(b, a)]);
  }
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (found.length >= most) break;
    if (Array.isArray(a) && !(name in a && name in b)) continue;
    found.push(...differences(a[name], b[name], most - found.length, `${at}.${name}`));
  }
  return found;
}
// Objects that only formulas have get a number of their own, `from` and above, and both sides count them differently.
function withoutBoxes(lifted, from) {
  const boxes = lifted.kinds.map(([id]) => id).filter((id) => id >= from && id < from + 2 ** 28);
  if (!boxes.length) return lifted;
  let text = JSON.stringify(lifted);
  for (const [n, id] of boxes.sort((a, b) => a - b).entries()) text = text.replaceAll(`${id}`, `${4e15 + n}`);
  return JSON.parse(text);
}
const LONG = 20_000_000; // Bytes of steps from which on a sum stands for each formula
const hasSumsIn = (records) => stepsOf(records).length > LONG;
/** The lift of the JavaScript, or null */
export function mineOf(records) {
  const dispatch = findDispatch(records);
  const lifted = dispatch && lift(records, { dispatch });
  const hasSums = hasSumsIn(records);
  const more = lifted && { before: beforeOf(lifted), ...readOf(lifted) };
  return lifted && withoutBoxes(JSON.parse(liftOf(lifted, more, { hasSums, hasBig: true })), 3e9);
}
/** The newest copy of each program, and what was read to find each instruction */
export const readOf = ({ programs, steps }) => ({
  programs: [...new Map(programs.map(({ object, elements }) => [object, elements]))].map(([object, elements]) => {
    return { object, numbers: elements.map((n) => valueOf(n)) };
  }),
  read: steps.map(({ read }) => valueOf(read.v)),
});
/** Runs c1-compare with the question for a lift of this trace. `more`: what else belongs into its line */
export function asked(what, records, more = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-whole-'));
  try {
    const [question, steps, lines] = ['question', 'steps', 'lines'].map((name) => path.join(folder, name));
    writeFileSync(question, liftQuestion(records, decodersOf(records)));
    writeFileSync(steps, stepsOf(records));
    writeFileSync(lines, JSON.stringify({ question, steps, ...more }));
    const out = execFileSync(programOf('c1-compare'), [what, lines], {
      encoding: 'utf8',
      maxBuffer: 1 << 29,
      env: { ...process.env, RUST_BACKTRACE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } finally {
    if (!process.env.C1_KEEP) rmSync(folder, { recursive: true });
  }
}
/** { mine, other }: the lift of the JavaScript and the one of the core. `other.fault`: why there is none */
export function both(records) {
  const mine = mineOf(records);
  const answer = asked('lift', records, hasSumsIn(records) ? { sums: 1 } : {});
  const other = answer?.kinds ? withoutBoxes(answer, 2 ** 30) : answer;
  // The core says it of some more objects than JavaScript was asked about.
  const known = new Set(mine?.before.objects.map(([id]) => id));
  if (other?.before) other.before.objects = other.before.objects.filter(([id]) => known.has(id));
  return { mine: inOrder(mine), other: inOrder(other) };
}
