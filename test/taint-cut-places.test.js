// V8 cuts a place that is not whole towards zero, and what is no number is 0. The first two entries here are equal and
// have other sources, so whoever takes the wrong one does not see it by the value.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

const ENTRIES = ['Math.random()', 'Date.now()'].map((api) => `97 + ${api} * 0`).join();
const MADE = {
  text: `String.fromCharCode(${ENTRIES}) + 'bc'`,
  list: `[${ENTRIES}, 98, 99]`,
  bytes: `new Uint8Array([${ENTRIES}, 98, 99])`,
};
/** What was handed out: one text for each piece with its sources */
async function told(made, code) {
  const { recording } = await run(`const x = ${made}; Symbol.for('' + ${code});`, true, undefined, ['--steps']);
  const { handed, odd } = follow(recording.records);
  assert.equal(odd, 0);
  return handed.flatMap(({ pieces }) => pieces.map(({ text, from }) => `${text} ${[...from].flat().join(' ')}`));
}

for (const [name, made] of Object.entries(MADE))
  test(`at() of a ${name} names the entry that V8 takes`, { skip }, async () => {
    const letter = name === 'text' ? 'a' : 97;
    assert.deepEqual(await told(made, 'x.at(1.5)'), [`${letter} Date.now value`]);
    assert.deepEqual(await told(made, 'x.at(-1.5)'), [], 'the last one is a constant');
    assert.deepEqual(await told(made, "x.at(+'x')"), [`${letter} Math.random value`]);
    // Always the same, so nothing that the browser told
    for (const place of ['NaN', '-Infinity * 0'])
      assert.deepEqual(await told(made, `x.at(${place})`), [`${letter} Math.random value`], place);
  });

// A call, and the same one with places that are whole
const SAME = {
  list: {
    'x.at(-3.5)': 'x.at(-3)',
    'x.at(-0.5)': 'x.at(0)',
    'x.slice(1.5).join()': 'x.slice(1).join()',
    'x.slice(-3.5).join()': 'x.slice(-3).join()',
    'x.slice(0, 1.5).join()': 'x.slice(0, 1).join()',
    'x.slice(0, 1 / 0).join()': 'x.slice(0, 4).join()',
    'x.splice(1.5, 1).join()': 'x.splice(1, 1).join()',
    '(x.splice(1.5, 1), x).join()': '(x.splice(1, 1), x).join()',
    '(x.splice(0, 1.5), x).join()': '(x.splice(0, 1), x).join()',
  },
  bytes: {
    'x.at(-3.5)': 'x.at(-3)',
    'x.slice(1.5).join()': 'x.slice(1).join()',
    "x.slice(+'x', 1.5).join()": 'x.slice(0, 1).join()',
    'x.subarray(1.5).join()': 'x.subarray(1).join()',
    'x.subarray(-3.5, -1.5).join()': 'x.subarray(-3, -1).join()',
    'x.fill(7, 1.5).join()': 'x.fill(7, 1).join()',
    'x.copyWithin(0, 1.5).join()': 'x.copyWithin(0, 1).join()',
  },
};
for (const [name, calls] of Object.entries(SAME))
  for (const [call, whole] of Object.entries(calls))
    test(`${call} of ${name} names the same as ${whole}`, { skip }, async () => {
      assert.deepEqual(await told(MADE[name], call), await told(MADE[name], whole));
    });
