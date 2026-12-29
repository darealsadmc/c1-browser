// An explanation made from one recording, tested on recordings with other input.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hard } from '../bench/hard-vm.js';
import { yes } from '../bench/lookalikes.js';
import { change } from '../src/formula.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { test as testOn } from '../src/verdicts.js';
import { run, skip } from './hook.js';

const recorded = async (source) => (await run(source, true, null, ['--steps'])).recording.records;
async function explained(first, ...others) {
  const lifted = lift(await recorded(first));
  const more = await Promise.all(others.map(async (source) => lift(await recorded(source), { like: lifted })));
  return { lifted, vm: explain(lifted), more };
}

test('formulas hold on input the VM never got, and only new values count as cases', { skip }, async () => {
  const { source, opcode } = hard(3);
  const inputs = [
    { name: 'chrome', list: [5, 9, 1000] },
    { name: 'x', list: [] },
    { name: 'longer é漢', list: [-1, 2 ** 31, 7] },
  ];
  const { lifted, vm, more } = await explained(...inputs.map(source));
  const verdicts = testOn(vm, lifted, more);
  assert.deepEqual(
    [...verdicts.values()].filter((v) => v.refuted || v.unseen || v.open || v.unexplained),
    [],
  );
  const steps = [...verdicts.values()].reduce((n, v) => n + v.cases + v.repeated, 0);
  assert.equal(steps, more[0].steps.length + more[1].steps.length, 'every step was judged');
  assert.match(verdicts.get(opcode.MATH).verdict, /^passed \d\d cases$/);
  // What only depends on the program saw nothing new, whatever the input was.
  assert.equal(verdicts.get(opcode.NUM).verdict, 'untested');
  assert.ok(verdicts.get(opcode.NUM).repeated > 10);
  // The recording it was made from proves nothing.
  const itself = testOn(vm, lifted, [lifted]);
  assert.deepEqual([...new Set([...itself.values()].map((v) => v.verdict))], ['untested']);
});

test('a wrong formula is refuted, and a new way is told as one', { skip }, async () => {
  const { stack } = yes;
  const { lifted, vm, more } = await explained(stack([9, 14, 3, 27]), stack([200, 7, 91, 15, 3]));
  const [way] = vm.opcodes.get(5).blocks.get('start');
  const isSum = (g) => g[0] === '+' && g[1][0] === 'cell' && g[2][0] === 'cell';
  const wronged = (f) => change(f, (g) => (isSum(g) ? ['-', g[1], g[2]] : g));
  way.shape.effects = way.shape.effects.map((e) => ({ ...e, f: wronged(e.f) }));
  const wrong = testOn(vm, lifted, more).get(5);
  assert.match(wrong.verdict, /^refuted in \d+ steps$/);
  assert.equal(wrong.examples[0].pc, 21);

  const { tape } = yes;
  const short = await explained(tape([9, 14, 3, 27]), tape([]));
  const loop = testOn(short.vm, short.lifted, short.more).get(5);
  assert.deepEqual([loop.unseen, loop.examples[0].why], [1, 'the handler never went this way before']);
  assert.match(loop.verdict, /1 steps went a way that is not explained/);
});
