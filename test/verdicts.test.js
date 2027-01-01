// An explanation made from one recording, tested on recordings with other input.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hard } from '../bench/hard-vm.js';
import { yes } from '../bench/lookalikes.js';
import { unrunVm } from './analysis.js';
import { run, skip } from './hook.js';

// The first VM with a function that its opcode 4 calls to multiply. The instruction is the same with another one.
const withProduct = (product) => (input) =>
  `var product=(a,b)=>${product};${yes.stack(input).replace('Math.imul(s.pop(),s.pop())', 'product(s.pop(),s.pop())')}`;
const recorded = async (source) => (await run(source, true, null, ['--steps'])).recording.records;
test('formulas hold on input the VM never got, and only new values count as cases', { skip }, async () => {
  const { source, opcode } = hard(3);
  const inputs = [
    { name: 'chrome', list: [5, 9, 1000] },
    { name: 'x', list: [] },
    { name: 'longer é漢', list: [-1, 2 ** 31, 7] },
  ];
  const [first, ...others] = await Promise.all(inputs.map((input) => recorded(source(input))));
  const vm = await unrunVm(first);
  for (const other of others) {
    const verdicts = vm.testOn(other);
    assert.deepEqual(
      verdicts.filter((v) => v.refuted || v.unseen || v.open || v.unexplained),
      [],
    );
    const steps = verdicts.reduce((n, v) => n + v.cases + v.repeated, 0);
    assert.equal(steps, (await unrunVm(other)).about.score.steps, 'every step was judged');
    const of = (number) => verdicts.find((v) => v.opcode === number);
    assert.match(of(opcode.MATH).verdict, /^passed \d+ cases$/);
    // What only depends on the program saw nothing new, whatever the input was.
    assert.equal(of(opcode.NUM).verdict, 'untested');
    assert.ok(of(opcode.NUM).repeated > 5);
  }
  // The recording it was made from proves nothing.
  assert.deepEqual([...new Set(vm.testOn([...first]).map((v) => v.verdict))], ['untested']);
});

test('a wrong formula is refuted, and a new way is told as one', { skip }, async () => {
  // In the second recording the function gives something else, as if the formula of the first one were wrong.
  const vm = await unrunVm(await recorded(withProduct('Math.imul(a,b)')([9, 14, 3, 27])));
  const wronged = withProduct('Math.imul(a,b)+1')([200, 7, 91, 15, 3]);
  const [wrong] = vm.testOn(await recorded(wronged)).filter((v) => v.opcode === 4);
  assert.match(wrong.verdict, /^refuted in \d+ steps$/);
  assert.equal(wrong.examples[0].pc, 17);

  const short = await unrunVm(await recorded(yes.tape([9, 14, 3, 27])));
  const [loop] = short.testOn(await recorded(yes.tape([]))).filter((v) => v.opcode === 5);
  assert.deepEqual([loop.unseen, loop.examples[0].why], [1, 'the handler never went this way before']);
  assert.match(loop.verdict, /1 steps went a way that is not explained/);
});
