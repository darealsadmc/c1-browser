// splice() that takes out, puts in or replaces entries below the top of a stack. How many lie above them stands in the
// code, so each entry that moves is followed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (handler) => `(function (x) {
  const c = [0, 0, 1, 5, 1, 3, 2, 3, 1, 9, 0, 0, 2, 3, 1, 2, 0, 0, 4], s = [1, 2], r = [x];
  let p = 0, h = 0;
  const H = [
    () => { s.push(r[c[p++]]); }, () => { s.push(c[p++]); }, () => { ${handler} },
    () => { const b = s.pop(); s.push(s.pop() * 31 + b | 0); },
  ];
  while (c[p] !== 4) H[c[p++]]();
  while (s.length) h = h * 31 + s.pop() | 0;
  return h;
})(6)`;
const read = async (handler) => {
  const choice = await chooseVm((await traceOf(script(handler)))[0], resultOf);
  return { reading: readingOf(choice), choice };
};
const FOLLOWED = {
  'takes the one below the top': 'const y = s.splice(s.length - 2, 1)[0]; s.push(s.pop() - y);',
  'takes two below the top': 'const t = s.length, y = s.splice(t - 3, 2); s.push(y[0] - y[1] * 2);',
  'puts one in below the top': 's.splice(s.length - 1, 0, 7);',
  'puts in more than it takes': 's.splice(s.length - 1, 1, 7, 8);',
  'puts in what it was given': 's.splice(s.length - 2, 0, s.length, s[s.length - 1]);',
  'changes two': 's.splice(s.length - 2, 2, s[s.length - 1], s[s.length - 2]);',
  'counts from the end': 'const y = s.splice(-2, 1)[0]; s.push(y);',
  'uses the length behind it': 'const y = s.splice(s.length - 2, 1)[0]; s.push(y + s.length);',
};
for (const [name, handler] of Object.entries(FOLLOWED))
  test(`splice() ${name}`, { skip }, async () => {
    const { reading, choice } = await read(handler);
    assert.equal(reading.state, 'checked', reading.why.join('; '));
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.doesNotMatch(code, /splice|\][[]\d/, code);
  });

// How many entries move depends on how much is in the list or on a value, and that is not followed.
const LEFT = {
  'takes the lowest one': 'const y = s.splice(0, 1)[0]; s.push(y);',
  'begins where a value says': 'const y = s.splice(s.length - 1 - (x & 1), 1)[0]; s.push(y);',
};
for (const [name, handler] of Object.entries(LEFT))
  test(`nothing wrong is told where splice() ${name}`, { skip }, async () => {
    const { reading } = await read(handler);
    assert.ok(/^(checked|open|none)$/.test(reading.state), reading.why.join('; '));
  });

const COUNTED = {
  'takes as many as a value says': 'const y = s.splice(s.length - 2, x & 1); s.push(y.length);',
  'takes none or two': 'const y = s.splice(s.length - 2, (x & 1) * 2); s.push(y.length, 4);',
  'takes and puts in': 's.splice(s.length - 1, x & 1, 7);',
};
for (const [name, handler] of Object.entries(COUNTED))
  test(`splice() ${name}: another number is a way of its own`, { skip }, async () => {
    const { reading, choice } = await read(handler);
    assert.match(reading.state, /^(checked|assumed)$/, reading.why.join('; '));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const vm = new Function('stopped', `return ${code}`)(() => 'another way');
    const answers = [6, 0, -8, 100, 7, 1, -3].map((x) => {
      const got = vm(...params.map(({ value }) => (value === 6 ? x : value)));
      const right = (0, eval)(script(handler).replace(/\(6\)$/, `(${x})`));
      return got === right ? 'right' : got;
    });
    assert.deepEqual(answers, [...Array(4).fill('right'), ...Array(3).fill('another way')], code);
  });
