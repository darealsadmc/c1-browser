import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yes } from '../bench/lookalikes.js';
import { generate } from '../bench/vm.js';
import { CALC, Shadow, stepsOf } from '../src/shadow.js';
import { run, skip } from './hook.js';

const INPUT = [9, 14, 3, 27];
const programs = Object.fromEntries(Object.entries(yes).map(([name, make]) => [name, make(INPUT)]));
for (const dispatch of ['table', 'switch', 'jump'])
  programs[dispatch] = `${generate({ seed: 7, dispatch, worker: false }).script};solve([102,114,49])`;
// What a text given to eval finds outside is looked up by its name, and the hook writes no scope for that.
programs['made by a direct eval'] = `const ops = []; let sum = 0; function load(text) { eval(text); }
  load('ops[2] = function (a) { sum += a; return typeof missing + sum; };'); load('var sum = 5; ops[3] = sum;');
  for (let i = 0; i < 20; i++) ops[2](i); ops[2](ops[3])`;
const steps = async (source, option) => (await run(source, true, null, [option])).recording.records;

for (const [name, source] of Object.entries(programs)) {
  test(`every value V8 had is worked out from the bytecodes: ${name}`, { skip }, async () => {
    const [short, whole] = await Promise.all([steps(source, '--steps'), steps(source, '--steps=all')]);
    const checked = new Shadow(whole).run(stepsOf(whole));
    assert.ok(checked.compared > checked.steps / 4, `only ${checked.compared} of ${checked.steps} were compared`);
    assert.equal(checked.odd, 0);
    const usual = new Shadow(short).run(stepsOf(short));
    assert.equal(usual.steps, checked.steps);
    assert.ok(stepsOf(short).length < stepsOf(whole).length);
  });
}

test('a calculation that is wrong here does not go unnoticed', { skip }, async () => {
  const records = await steps(programs.stack, '--steps=all');
  const right = CALC['+'];
  CALC['+'] = (a, b) => a + b + 1;
  try {
    assert.ok(new Shadow(records).run(stepsOf(records)).odd > 0);
  } finally {
    CALC['+'] = right;
  }
});
