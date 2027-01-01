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
import { LOST } from '../src/vm-states.js';
import { liftOf, valueOf } from './told-lifts.js';

// What has no order
const SETS =
  'code arrays plain copied handlers listed sites names spoken globals originals own workedOut constants unsaid said named ahead known reads began aside evaluated lacks kinds collections unseen'.split(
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
  if (Array.isArray(a) && a.length !== b.length) found.push([`${at}.length`, a, b]);
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (found.length >= most) break;
    if (Array.isArray(a) && !(name in a && name in b)) continue;
    found.push(...differences(a[name], b[name], most - found.length, `${at}.${name}`));
  }
  return found;
}
const LONG = 20_000_000; // Bytes of steps from which on a sum stands for each formula
// What else was seen while the VM ran, as core/src/bin/c1-compare/whole.rs writes it
const besideOf = (lifted) => ({
  onlyAdded: lifted.onlyAdded.map(String),
  ...{ unfollowed: lifted.unfollowed, rewrittenBy: lifted.rewrittenBy, strangers: [...lifted.strangers] },
  ...{ evaluated: [...lifted.evaluated], isOwnPicked: lifted.isOwnPicked, lacks: lifted.lacks && [...lifted.lacks] },
  counts: [lifted.cut, lifted.total, lifted.read],
  made: lifted.made.map(({ opcode, code, text = null, at, by, during }) => [
    ...[valueOf(opcode), code, text, at, by.code, by.script, by.offset],
    ...[during.step, `${during.opcode}`, during.pc],
  ]),
});
// What the VM held: every place with all that was written there, and all places at a few steps
function heldOf({ states }) {
  const told = (v) => (v === LOST ? null : [valueOf(v, true)]);
  const known = (one) => (one ? told(one.v) : null);
  const byOf = ({ by }) => (by ? [by.name, by.code?.number ?? -1] : []);
  const write = (one) => one && [one.step, told(one.v), one.how, ...byOf(one)];
  const { length } = states;
  const steps = Array.from({ length }, (_, n) => states.step(n));
  const places = states.places.map(({ key, name, run, first, seen = -1 }, id) => [
    ...[key, name, run, seen, first < 0 ? null : told(states.beginning(id))],
    ...[known(states.end(id)), write(states.writer(id, length - 1)), [...states.history(id)].map(write)],
  ]);
  const at = Array.from({ length: Math.min(length, 8) }, (_, n) => Math.floor((n * length) / 8));
  return {
    steps: steps.map(({ pc, kind, run, at }) => [pc, String(kind), run, at]),
    places,
    asked: at.map((n) => [n, places.map((_, id) => known(states.value(id, n)))]),
  };
}
// Objects that only formulas have get numbers of their own, in the order in which they were made. Which numbers those
// are says in JavaScript how many nodes there were.
const [BOXES, BOXES_OF_CORE] = [3e9, 2 ** 30];
function parsed(text, from) {
  const isBox = (id) => id >= from && id < from + 2 ** 28;
  const found = [...text.matchAll(/"o":(\d+)|"(\d+)\./g)].map(([, a, b]) => Number(a ?? b)).filter(isBox);
  const all = [...new Set(found)].sort((a, b) => a - b);
  const numbers = new Map(all.map((id, n) => [`${id}`, `${4e9 + n}`]));
  return JSON.parse(all.length ? text.replace(/\b\d{10}\b/g, (id) => numbers.get(id) ?? id) : text);
}
const hasSumsIn = (records) => stepsOf(records).length > LONG;
/** The lift of the JavaScript, or null. `how`: { formulas }, how many instructions get some */
export function mineOf(records, how = {}) {
  const dispatch = findDispatch(records);
  const lifted = dispatch && lift(records, { dispatch, ...how });
  const hasSums = hasSumsIn(records);
  return (
    lifted &&
    inOrder(
      parsed(liftOf(lifted, { beside: besideOf(lifted), held: heldOf(lifted) }, { hasSums, hasBig: true }), BOXES),
    )
  );
}
/** { mine, other }: the lift of the JavaScript and the one of the core. `other.fault`: why there is none */
export function both(records, how = {}) {
  const mine = mineOf(records, how);
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-whole-'));
  try {
    const [question, steps, lines] = ['question', 'steps', 'lines'].map((name) => path.join(folder, name));
    writeFileSync(question, liftQuestion(records, decodersOf(records), how));
    writeFileSync(steps, stepsOf(records));
    writeFileSync(lines, JSON.stringify({ question, steps, ...(hasSumsIn(records) && { sums: 1 }) }));
    const out = execFileSync(programOf('c1-compare'), ['lift', lines], {
      encoding: 'utf8',
      maxBuffer: 1 << 29,
      env: { ...process.env, RUST_BACKTRACE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { mine, other: inOrder(parsed(out, BOXES_OF_CORE)) };
  } finally {
    if (!process.env.C1_KEEP) rmSync(folder, { recursive: true });
  }
}
