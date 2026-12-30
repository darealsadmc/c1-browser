// A VM can give nothing back and leave its result on its stack, where whoever called it finds it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (end, x = 5) => `(function (x) {
  const c = [0, 40, 3, 7, 5, 6, 3, 0, 9, 1, 2, 4], s = [];
  let p = 0, done = false, t = 0;
  const H = [
    () => { s.push(c[p++]); }, () => { s.push(s.pop() * x); }, () => { s.push(s.pop() + s.pop()); },
    () => { s.push(s.pop() ^ 9); }, () => { done = true; }, () => { s.push(s[s.length - 1]); },
    () => { const t = c[p++]; if (s.pop() > 0) p = t; }, () => { s.push(s.pop() - 1); },
  ];
  const run = () => { while (!done) H[c[p++]](); };
  run();
  ${end}
})(${x})`;
const read = async (end) => {
  const choice = await chooseVm((await traceOf(script(end)))[0], resultOf);
  return { choice, reading: readingOf(choice) };
};

for (const [name, end] of Object.entries({
  'taken with pop()': 'return s.pop();',
  'read as the last entry': 'return s[s.length - 1];',
  'read by its number': 'return s[0];',
}))
  test(`a result on the stack, ${name}`, { skip }, async () => {
    const { choice, reading } = await read(end);
    assert.equal(reading.state, 'checked', reading.why.join('; '));
    assert.equal(reading.detail, '45');
    assert.doesNotMatch(reading.why.join(), /gave (nothing back, so|something else)/);
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const run = vm.runInNewContext(`(${code})`);
    for (const x of [5, 0, -2, 1.5])
      assert.equal(
        run(...params.map(({ value }) => (value === 5 ? x : value))),
        vm.runInNewContext(script(end, x)),
        code,
      );
  });

test('a result on the stack that a variable of the page holds', { skip }, async () => {
  const inPage = (x) => `var out; ${script('out = s;', x)}; out.pop()`;
  const choice = await chooseVm((await traceOf(inPage(5)))[0], resultOf);
  assert.equal(readingOf(choice).state, 'checked', readingOf(choice).why.join('; '));
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const given = params.map(({ value }) => (value === 5 ? 7 : value));
  assert.equal(vm.runInNewContext(`(${code})`)(...given), vm.runInNewContext(inPage(7)), code);
});

test('a script that calculates on with what the VM left says so', { skip }, async () => {
  const { reading } = await read('t = s.pop(); p = 0; done = false; run(); return t + s.pop();');
  assert.equal(reading.state, 'fits');
  assert.match(reading.why.join(), /the script gave something else than what this left in its memory/);
});

test('a length that the script uses itself is still a part of the result', { skip }, async () => {
  const { reading } = await read('return s.length * 1000 + s.pop();');
  assert.doesNotMatch(reading.state, /^checked$/);
  assert.notEqual(reading.detail, '45');
});

test('a difference can also come from what the script does behind the VM, and that is said', { skip }, async () => {
  const { reading } = await read('const taken = s.pop(); return x > 100 ? 0 : taken;');
  assert.equal(reading.state, 'differs');
  assert.match(reading.why[0], /than the script, or the script did more with what it took from the memory of the VM$/);
});
