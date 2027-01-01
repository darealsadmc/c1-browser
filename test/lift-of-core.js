// The core's own lift of a trace, as c1-compare writes it: what each instruction of the VM in the trace did
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { programOf } from './built-core.js';
import { wholeQuestion } from '../src/core.js';
import { stepsOf } from '../src/shadow.js';

// What has no order
const SETS =
  'code arrays plain copied handlers listed sites names spoken globals originals makers own workedOut constants unsaid said named ahead known reads began aside evaluated addressed variables lists views places objects programs kinds collections unseen madeBefore'.split(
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
    const hasOrder = name === 'places' && 'asked' in v; // Those that were held, and not those before the first step
    return one && SETS.includes(name) && !hasOrder ? one.map((entry) => JSON.stringify(entry)).sort() : one;
  };
  return Object.fromEntries(all.map((name) => [name, sorted(name)]));
}
// What only the formulas have, such as the object with the variables that a function changes, has a number above all
// that V8 gave. Where they begin is not the same on both sides, so each gets its place among those that are named.
export function sameBoxes(json, from, until) {
  // An object, a name, or the beginning of either, and no number that was held
  const BOX = /("o":|"|\[)(\d{10})(?=[,.}"])(?!,(?:true|false)\])/g;
  const LISTS = /(?<="(?:arrays|plain|copied|listed|code|handlers|given|madeBefore)":\[)[\w,]+/g;
  const boxesIn = (text) => {
    // A number that the program works with looks the same behind a bracket.
    const found = [...text.matchAll(BOX)].filter(([, before]) => before !== '[').map(([, , id]) => id);
    found.push(...[...text.matchAll(LISTS)].flatMap(([ids]) => ids.split(',')));
    return new Set(found.map(Number).filter((id) => id >= from && id < until));
  };
  if (!boxesIn(json).size) return json;
  const all = boxesIn(JSON.stringify({ ...JSON.parse(json), before: null })); // Rust says that of more objects
  const names = new Map([...all].sort((a, b) => a - b).map((id, n) => [`${id}`, 9e15 + n]));
  const called = (id) => names.get(id) ?? id;
  const inList = (ids) => ids.split(',').map(called).join();
  return json.replace(BOX, (whole, before, id) => before + called(id)).replace(LISTS, inList);
}
const LONG = 20_000_000; // Bytes of steps from which on a sum stands for each formula
export const hasSumsIn = (records) => stepsOf(records).length > LONG;
/**
 * What c1-compare writes for the question of a lift of this trace. `more`: what else belongs into its line, with
 * `other`, the records of another trace. `isRepaired`: also without the faults that the core only has to be compared,
 * see core/src/repairs.rs. `how`: as `both` takes it
 */
export function asked(what, records, { other, ...more } = {}, { isByCalls = false, isRepaired, ...how } = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-whole-'));
  try {
    const files = (of, name) => {
      const [question, steps] = ['question', 'steps'].map((what) => path.join(folder, `${name}${what}`));
      writeFileSync(question, wholeQuestion(of, how));
      writeFileSync(steps, stepsOf(of));
      return { question, steps };
    };
    const lines = path.join(folder, 'lines');
    const second = other && { other: files(other, 'other-') };
    const from = { [isByCalls ? 'calls' : 'whole']: 1 };
    writeFileSync(lines, JSON.stringify({ ...files(records, ''), ...from, ...second, ...more }));
    return execFileSync(programOf('c1-compare'), [what, lines], {
      encoding: 'utf8',
      maxBuffer: 1 << 29,
      env: { ...process.env, RUST_BACKTRACE: '1', ...(isRepaired && { C1_REPAIRED: '1' }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } finally {
    if (!process.env.C1_KEEP) rmSync(folder, { recursive: true });
  }
}
/** What the core writes of a lift: as JSON, in an order of its own. `how` as for asked() */
export const answerOfCore = (records, how) =>
  asked(
    'lift',
    records,
    { ...(hasSumsIn(records) && { sums: 1 }), ...(how.position && { position: how.position }) },
    how,
  );
/** The lift of the core alone, sorted as both() gives it. `how` as for asked() */
export const liftOfCore = (records, how = {}) =>
  inOrder(JSON.parse(sameBoxes(answerOfCore(records, how), 2 ** 30, 2e9)));
