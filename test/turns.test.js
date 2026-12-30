// A decompiled program that is run to be checked ends after a number of rounds, whatever else the computer does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { chooseVm, noProgram } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { lift } from '../src/lift.js';
import { TooMuch } from '../src/limit.js';
import { tryOnRecorded } from '../src/recorded-result.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { TURNS, withTurns } from '../src/turns.js';
import { skip } from './hook.js';

const run = (code) => (0, eval)(`${code}\nvm()`); // Our own code
const LOOPS = {
  while: 'let n = 0;\n  while (n < 9) {\n    n += 1;\n  }',
  do: 'let n = 0;\n  do {\n    n += 1;\n  } while (n < 9);',
  named: 'let n = 0;\n  loop1: while (true) {\n    n += 1;\n    if (n === 9) {\n      break loop1;\n    }\n  }',
};
for (const [name, body] of Object.entries(LOOPS)) {
  test(`rounds of a loop are counted: ${name}`, () => {
    const code = `function vm() {\n  ${body}\n  return n;\n}`;
    assert.equal(run(withTurns(code, 9)), 9);
    assert.throws(() => run(withTurns(code, 8)), { message: `${TURNS} 8 times` });
  });
}

test('a program that goes round for ever is wrong, and not only slow', { skip }, async () => {
  const { code, seen } = programs.fnv1a;
  const [records] = await traceOf(compile(code, { seed: 3 }).source(seen));
  const { chosen } = await chooseVm(records, resultOf);
  const { lifted, explained } = chosen;
  const made = decompile(lifted, explained);
  assert.equal((await tryOnRecorded(made, lifted, lifted.runs[0], resultOf)).verdict, 'same');
  const endless = { ...made, code: made.code.replace(/while \(.*\) \{/, 'while (true) {') };
  assert.notEqual(endless.code, made.code);
  const { verdict, why } = await tryOnRecorded(endless, lifted, lifted.runs[0], resultOf);
  assert.deepEqual([verdict, why], ['other', 'with the recorded input it does not come to an end']);
});

test('a trace that is too much to follow ends with words, and every place is tried', { skip }, async () => {
  const { code, seen } = programs.md5;
  const [records] = await traceOf(compile(code, { seed: 3 }).source(seen));
  assert.throws(() => lift(records, { limits: { seconds: 0 } }), TooMuch);
  const { chosen, others } = await chooseVm(records, resultOf, undefined, { seconds: 0 });
  assert.equal(chosen, null);
  assert.ok(others.length && others.every((one) => !one.lifted && one.against.length));
  assert.match(
    noProgram({ chosen, others }).message,
    /stopped at step \d+ of the trace, \d+ % of it: it takes more than 0 seconds/,
  );
});

test('functions of a program that call themselves come to an end', () => {
  const heads = ['const f1 = function (n) {', 'const f1 = (n) => { // takes n; gives a number'];
  for (const head of heads) {
    const code = `function vm(n = INPUT) {\n  ${head}\n    if (n < 2) return n;\n    return f1(n - 1) + f1(n - 2);\n  };\n  return f1(n);\n}`;
    const of = (n) => code.replace('INPUT', n);
    assert.equal(run(withTurns(of(5), 15)), 5);
    assert.throws(() => run(withTurns(of(5), 14)), { message: `${TURNS} 14 times` });
    assert.throws(() => run(withTurns(of(2 ** 32), 1000)), { message: `${TURNS} 1000 times` });
  }
});
