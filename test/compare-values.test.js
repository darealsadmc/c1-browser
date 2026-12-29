// Two recordings where one API gave other values: `compare` must list it under other_values.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

// Each answer is [what was asked for, what it gave], as with the parameters of WebGL.
async function readsOf(t, ...runs) {
  const { call, file } = desk(t);
  const [a, b] = runs.map((answers, n) => {
    const site = new Site();
    const at = site.script('https://cdn.example/a.js', 'function look(){return 1}');
    for (const [asked, value] of answers)
      site.read(at(1), 'WebGL', 'getParameter', value, { args: [{ value: asked, kind: typeof asked }] });
    return file(`${n}.c1rec`, site.end());
  });
  return (await call('compare', { a, b })).reads;
}
const otherValues = async (...all) => (await readsOf(...all)).other_values.total;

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

test('a question that only one recording asked is told', async (t) => {
  const { other_questions: questions, other_values: values } = await readsOf(t, [['vendor', 'X']], [['renderer', 'Y']]);
  assert.equal(values.total, 0);
  assert.deepEqual([questions.only_in_a.total, questions.only_in_b.total], [1, 1]);
  assert.match(JSON.stringify(questions.only_in_a.items), /vendor/);
  assert.match(JSON.stringify(questions.only_in_b.items), /renderer/);
  const { other_questions: none } = await readsOf(t, [['a', 'X'], ['b', 'Y']], [['b', 'Y'], ['a', 'X']]); // prettier-ignore
  assert.deepEqual([none.only_in_a.total, none.only_in_b.total], [0, 0]);
  const { other_questions: kinds } = await readsOf(t, [[1, 'X']], [['1', 'X']]);
  assert.deepEqual([kinds.only_in_a.total, kinds.only_in_b.total], [1, 1], 'also of the number 1 and the text');
});

test('the number 1 and the text 1 are two answers, and the answer says how two values differ', async (t) => {
  const said = async (a, b) => {
    const { total, items } = (await readsOf(t, [['a', a]], [['a', b]])).other_values;
    return [total, ...(items[0]?.data.values ?? [])];
  };
  assert.deepEqual(await said(1, '1'), [1, '1', '"1"']);
  const long = 'x'.repeat(5000);
  assert.deepEqual(await said(`${long}1`, `${long}2`), [1, 'from letter 5001: 1', 'from letter 5001: 2']);
  assert.deepEqual(await said('x', 'x'), [0]);
});
