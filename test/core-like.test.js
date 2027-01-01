// Two recordings of one VM in Rust: the second one is lifted with the names of the first, as JavaScript does it, and
// then it says which formulas of the first hold for it and what the code of the first is. `C1_SEED` and `C1_COUNT`
// choose other random programs, `C1_CASES` other VMs of the benchmark, by name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CASES } from '../bench/benchmark/cases.js';
import { explain } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './built-core.js';
import { isAsked, scripts } from './random-lifts.js';
import { sourcesOf } from './told-code.js';
import { aroundOf, followedIn, SEEN, shownOf, topsOf } from './told-shown.js';
import { asked } from './lift-of-core.js';
import { differences, inBoth, toldLift } from './whole-lifts.js';

const MOST = 150_000; // Bytes of the steps in a trace that is not named here
const NAMED = process.env.C1_CASES?.split(' ');
const str = JSON.stringify;

// What the random scripts are called with, and something else. A function in front gives all others new numbers.
const OTHERS = [
  ['([5,12,7,30],6,11)', '([9,2,40],3,10)'],
  ['run(0, [6, 11])', 'run(0, [3, 8])'],
  ['([0])', '([7,1,300])'],
];
// A program that jumps to where its input says ends with few inputs.
const ofJumps = [['([0])', '([1])']];
const otherOf = (script, n, name) => {
  const others = `${name}`.startsWith('chosen/') ? ofJumps : OTHERS;
  const changed = others.reduce((all, [from, to]) => all.replace(from, to), script);
  return n % 3 ? changed : `(() => [${n}])();\n${changed}`;
};
/** Whether there is a VM in both */
async function compare(script, second, name, most = Infinity) {
  const [[records], [other]] = [await traceOf(script), await traceOf(second)];
  if (stepsOf(records).length > most || stepsOf(other).length > most) return false;
  const dispatch = findDispatch(records);
  const lifted = dispatch && lift(records, { dispatch });
  if (!lifted) return false;
  const explained = explain(lifted);
  const like = lift(other, { like: lifted });
  const line = { sources: sourcesOf(records), tops: topsOf(lifted), followed: followedIn(lifted) };
  const told = asked('like', records, { ...line, around: aroundOf(lifted), other });
  const [otherLift, shown] = told.trim().split('\n');
  // One of which the function with the dispatcher did not run has no lift in Rust.
  const isThere = otherLift !== 'null';
  const both = isThere || like.steps.length ? inBoth(toldLift(like), otherLift) : {};
  const mine = JSON.parse(str(shownOf(lifted, explained, [like], [like])));
  const [first] = [...differences(both.mine, both.other), ...differences(mine, JSON.parse(shown))];
  assert.equal(first && `${name} ${first[0]}: ${str(first.slice(1)).slice(0, 600)}`, undefined);
  return isThere;
}

test('random programs', { skip }, async (t) => {
  let found = 0;
  for (const [n, [seed, name, script]] of [...scripts()].entries())
    if (script && isAsked(n, name)) found += Number(await compare(script, otherOf(script, seed, name), name));
  t.diagnostic(`${found} pairs, ${str(SEEN)}`);
  assert.ok(found > 0, 'no program was a VM');
});

test('the VMs of the benchmark', { skip }, async (t) => {
  let found = 0;
  for (const [n, { name, load }] of CASES.entries()) {
    if (NAMED ? !NAMED.includes(name) : !isAsked(n, name)) continue;
    const { script, seen, second } = load();
    if (await compare(script(seen), script(second), name, NAMED ? Infinity : MOST)) found++;
  }
  t.diagnostic(`${found} pairs, ${str(SEEN)}`);
  assert.ok(found > 0, 'no script had a VM');
});
