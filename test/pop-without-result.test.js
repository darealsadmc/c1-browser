// A list that came in loses its last entry, and nobody uses what pop() gave. For an empty list nothing happens then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// `next`: more instructions behind the handler.
const script = (handler, next = '') => `(function (list) {
  const c = [0, 1, 0, 4, 3, 5, 1, ${next} 2, 4, 3, 6, 2, 3], r = [list, 0, 0, 0];
  let p = 0, done = false;
  const H = [
    () => { r[c[p++]] = r[c[p++]]; }, () => { ${handler} }, () => { r[2] = r[2] + ';' + r[3]; }, () => { done = true; },
    () => { r[c[p++]] = c[p++]; }, () => { r[2] = 'n' + r[1][0]; },
  ];
  while (!done) H[c[p++]]();
  return r[2];
})([4, 9, 7])`;
const read = async (handler, next) => {
  const choice = await chooseVm((await traceOf(script(handler, next)))[0], resultOf);
  assert.ok(choice.chosen, readingOf(choice).why.join('; '));
  const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
  return { reading: readingOf(choice), code };
};
// Gives what the program gives for an empty list.
const ofEmpty = (code) => new Function(`return ${code}`)()([]);

test('pop() without its result is right for an empty list as well', { skip }, async () => {
  const { reading, code } = await read('r[1].pop();', '5,');
  assert.equal(ofEmpty(code), 'nundefined;5;6', code);
  assert.equal(reading.state, 'checked', `${reading.why.join('; ')}\n${code}`);
  assert.match(code, /\.pop\(\);/);
});

// The program calculates the new length before it takes the entry away, and for an empty list that would be -1.
const LENGTHS = {
  'without its result': "r[1].pop(); r[2] = 'n' + r[1].length;",
  'with its result': "r[2] = 'n' + r[1].pop(); r[2] += r[1].length;",
};
for (const [name, handler] of Object.entries(LENGTHS))
  test(`a length after pop() is never wrong for an empty list: ${name}`, { skip }, async () => {
    const { code } = await read(handler);
    const right = name === 'with its result' ? 'nundefined0;5;6' : 'n0;5;6';
    let gave = right;
    try {
      gave = ofEmpty(code);
    } catch (e) {
      assert.match(e.message, /^Invalid array length$/, code);
    }
    assert.equal(gave, right, code);
  });

// Whether an entry is still there depends on how long the list was. A way that nobody recorded is no wrong answer.
const READS = {
  'after pop()': "r[1].pop(); r[2] = 'n' + r[1][0];",
  'before and after pop()': "const a = r[1][0]; r[1].pop(); r[2] = a + 'n' + r[1][0];",
  'after two of them': "r[1].pop(); r[1].pop(); r[2] = 'n' + r[1][0];",
};
for (const [name, handler] of Object.entries(READS))
  test(`an entry that is read by its number ${name}`, { skip }, async () => {
    const { reading, code } = await read(handler);
    assert.equal(reading.state, 'checked', `${reading.why.join('; ')}\n${code}`);
  });

test('a list that is as long as before is not asked how long it is', { skip }, async () => {
  const { reading, code } = await read("r[1].push(5); r[1].pop(); r[2] = 'n' + r[1][0];");
  assert.equal(reading.state, 'checked', `${reading.why.join('; ')}\n${code}`);
  assert.doesNotMatch(code, /stopped|if \(/, code);
});
