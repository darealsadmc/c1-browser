// Where an input went, against programs whose right answer is known from how they are written. The whole walk is no
// judge of them: it misses many of these ways itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { NO, PERHAPS, YES } from '../src/input-walk.js';
import { findDispatch, lift } from '../src/lift.js';
import { inputsOf, liftByWays } from '../src/lift-by-ways.js';
import { traceOf } from '../src/step-traces.js';
import { UnprovenNumbers } from '../src/unproven-numbers.js';
import { skip } from './hook.js';
import { END_NAMES, LONG_PATHS, PATHS, programOf } from './input-paths.js';
import { assertSame } from './same-formulas.js';

async function answerFor(path, end, isInput) {
  const [records] = await traceOf(programOf(path, end, isInput));
  const dispatch = findDispatch(records);
  const { counted, choices, doubt } = inputsOf(records, dispatch, lift(records, { dispatch }).runs);
  assert.equal(doubt, null);
  const found = [...(end === 'counter' ? counted : choices).values()];
  return { records, dispatch, answer: found.includes(YES) ? YES : found.length ? PERHAPS : NO };
}

// Each way is tried with two of the ends in turn, all of them with each other take minutes.
for (const [n, [name, path]] of Object.entries({ ...PATHS, ...LONG_PATHS }).entries()) {
  test(`an input is not lost through ${name}`, { skip }, async () => {
    for (const end of [END_NAMES[n % END_NAMES.length], END_NAMES[(n + 3) % END_NAMES.length]]) {
      const { records, dispatch, answer } = await answerFor(path, end, true);
      assert.notEqual(answer, NO, end);
      const taken = liftByWays(records, dispatch);
      // A counter with an input in it is no harm where the lift knows of it and writes `+k + 1`.
      if (end !== 'counter') assert.equal(taken, null, end);
      else if (taken) assertSame(lift(records, { dispatch }), taken.lifted);
    }
    const end = END_NAMES[n % END_NAMES.length];
    assert.notEqual((await answerFor(path, end, false)).answer, YES, `${end}, with a number of the program`);
  });
}

// What possible-flows.js refuses because it knows no order.
for (const name of ['functions/stack', 'hard/3', 'hard/21', 'eval/fnv1a', 'confuser-vm-light/gcd']) {
  test(`no input reaches the choice of an instruction, so it is lifted by ways: ${name}`, { skip }, async () => {
    const { script, seen } = caseNamed(name);
    const [records] = await traceOf(script(seen));
    const dispatch = findDispatch(records);
    const by = liftByWays(records, dispatch);
    assert.ok(by);
    assertSame(lift(records, { dispatch }), by.lifted);
  });
}

// `k++` of something that no rule proves to be a number.
for (const name of ['guard-plain/gcd', 'functions/captured', 'confuser-vm-middle/fnv', 'plain/sort', 'merged/sort']) {
  test(`the same counters are unproven as in the whole walk: ${name}`, { skip }, async (t) => {
    const { script, seen } = caseNamed(name);
    const [records] = await traceOf(script(seen));
    const dispatch = findDispatch(records);
    const counts = t.mock.method(UnprovenNumbers.prototype, 'counts');
    const { runs } = lift(records, { dispatch });
    const sites = new Set(counts.mock.calls.flatMap((call) => [...call.this.sites.keys()]));
    const { counters, doubt } = inputsOf(records, dispatch, runs);
    assert.equal(doubt, null);
    assert.deepEqual([...counters.keys()].sort(), [...sites].sort());
    // Where no code may be made, the index reads one bytecode after the other.
    const { counters: slowly } = inputsOf(records, dispatch, runs, { generates: false });
    assert.deepEqual(slowly, counters);
  });
}
