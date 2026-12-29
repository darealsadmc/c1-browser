// Two recordings where one API gave other values: `compare` must list it under other_values.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

// Each answer is [what was asked for, what it gave], as with the parameters of WebGL.
async function otherValues(t, ...runs) {
  const { call, file } = desk(t);
  const [a, b] = runs.map((answers, n) => {
    const site = new Site();
    const at = site.script('https://cdn.example/a.js', 'function look(){return 1}');
    for (const [asked, value] of answers)
      site.read(at(1), 'WebGL', 'getParameter', value, { args: [{ value: asked, kind: 'string' }] });
    return file(`${n}.c1rec`, site.end());
  });
  return (await call('compare', { a, b })).reads.other_values.total;
}

test('an API that gave one other value is told', async (t) => {
  assert.equal(await otherValues(t, [['vendor', 'X']], [['vendor', 'Y']]), 1);
});

test('one of two parameters with another value is told', async (t) => {
  const run = (renderer) => [['vendor', 'X'], ['renderer', renderer]]; // prettier-ignore
  assert.notEqual(await otherValues(t, run('A'), run('B')), 0);
});

test('an API whose five parameters all have other values is told', async (t) => {
  const run = (word) => [1, 2, 3, 4, 5].map((n) => [`parameter ${n}`, `${word}${n}`]);
  assert.notEqual(await otherValues(t, run('a'), run('b')), 0);
});

test('the end of a long value, and a value beside one in common, are told', async (t) => {
  const long = 'x'.repeat(5000);
  assert.equal(await otherValues(t, [['image', `${long}1`]], [['image', `${long}2`]]), 1);
  assert.equal(await otherValues(t, [['a', '1'], ['a', '2']], [['a', '1'], ['a', '3']]), 1); // prettier-ignore
});

test('the same answers in another order are no difference', async (t) => {
  assert.equal(await otherValues(t, [['a', '1'], ['b', '2'], ['a', '1']], [['b', '2'], ['a', '1']]), 0); // prettier-ignore
});
