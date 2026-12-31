// Whoever waits for a long trace sees how far it is and can end it, and what was found until then is there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { lift } from '../src/lift.js';
import { TooMuch, watched } from '../src/limit.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// Every round of the program writes one more entry, and at the end it adds them up.
const CODE = `function f(n) { const list = []; for (let i = 0; i < n; i++) list[i] = i * 7 % 13;
  let sum = 0; for (let i = 0; i < n; i++) sum = sum + list[i]; return sum; }`;
const ROUNDS = 1500;
process.env.C1_CORE = ''; // A walk in another program does not say how far it is, and nobody stops it
const traced = async () => (await traceOf(compile(CODE, { seed: 3 }).source([ROUNDS])))[0];

test('how far it is grows with the trace, and every stage has a name', { skip }, async (t) => {
  t.after(() => watched(null));
  const told = [];
  watched({ tell: (one) => told.push(one), stops: () => 0 });
  const records = await traced();
  const { chosen } = await chooseVm(records, resultOf);
  assert.equal(chosen.tried.verdict, 'same');
  const stages = [...new Set(told.map((one) => one.stage))];
  for (const name of [
    'functions that decode texts, in JavaScript',
    'dispatcher, first look, in JavaScript',
    'lift, pass 1 of 2',
    'lift, pass 2 of 2',
  ])
    assert.ok(stages.includes(name), `${name} in ${stages.join('; ')}`);
  for (const { at, part, used, left } of told.filter((one) => one.part !== undefined)) {
    assert.match(at, /^step \d+ of the trace, \d+ % of it$/);
    assert.ok(part >= 0 && part <= 1 && used > 0 && left > 0);
  }
});

for (const [stage, part] of [
  ['dispatcher, first look, in JavaScript', 0.5],
  ['lift, pass 1 of 2', 0.6],
  ['lift, pass 2 of 2', 0.3],
])
  test(`what was found until somebody stopped it is there: ${stage}`, { skip }, async (t) => {
    t.after(() => watched(null));
    const records = await traced();
    const whole = lift(records);
    let [stops, now] = [0, {}];
    // Asked before each look whether to go on, right after it was told where it is.
    watched({
      tell: (one) => (now = one),
      often: 0,
      stops: () => (stops ||= Number(now.stage === stage && now.part >= part)),
    });
    const fresh = [...records]; // Nothing of it is known yet
    const choice = await chooseVm(fresh, resultOf);
    assert.equal(stops, 1);
    const { lifted, explained } = choice.chosen;
    assert.match(lifted.ended, /^Stopped at step \d+ of the trace, \d+ % of it \(it uses \d+ MB/);
    assert.ok(
      lifted.steps.length > 100 && lifted.steps.length < whole.steps.length * 0.95,
      `${lifted.steps.length} steps`,
    );
    // They are the same as in the whole one.
    const [mine, all] = [lifted, whole].map(({ steps }) =>
      steps.slice(0, lifted.steps.length - 2).map((s) => [s.pc, s.opcode]),
    );
    assert.deepEqual(mine, all);
    assert.match(decompile(lifted, explained).code, /\* 7/);
    const reading = readingOf(choice);
    assert.equal(reading.state, 'open');
    assert.match(reading.why[0], /^Stopped at step/);
  });

test('one that is stopped before anything was found says so', { skip }, async (t) => {
  t.after(() => watched(null));
  const records = await traced();
  const whole = lift(records);
  let stops = 0;
  watched({ tell: () => stops++, often: 0, stops: () => stops });
  assert.throws(
    () => lift([...records], { dispatch: whole.dispatch }),
    (e) => e instanceof TooMuch && /^Stopped at/.test(e.message),
  );
});

test('a script that never ends says that it runs, and can be stopped', { skip }, async (t) => {
  t.after(() => watched(null));
  const told = [];
  watched({ tell: (one) => told.push(one), often: 50, stops: () => Number(told.length > 3) });
  await assert.rejects(traceOf('for (;;);'), /^Error: Stopped while the script ran/);
  assert.match(told[0].stage, /^the script runs/);
});
