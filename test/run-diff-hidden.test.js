// Two runs with one known difference each: `trace_diff` must not count every call as the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const text = (value) => [{ value, kind: 'string' }];

async function rowsOf(t, one, other) {
  const { call, file } = desk(t);
  const recorded = (act) => {
    const site = new Site();
    act(site, site.script('https://cdn.example/a.js', 'function look(){return 1}\nfunction ask(){look()}'));
    return site.end();
  };
  const [recording, against] = [file('a.c1rec', recorded(one)), file('b.c1rec', recorded(other))];
  return (await call('trace_diff', { recording, against })).total;
}
const widths = (values) => (site, at) => values.forEach((v) => site.read(at(1), 'Screen', 'get width', v));
const drawn = (calls) => (site, at) =>
  calls.forEach(([word, wide]) => site.read(at(1), 'Canvas', 'measureText', wide, { args: text(word) }));
const sent = (body) => (site, at) => site.request(at(1), 'https://a.example/in', { method: 'POST', body });
const got = (answer) => (site, at) => site.request(at(1), 'https://a.example/in', { answer });

test('two equal runs have no difference, and another value is one', async (t) => {
  assert.equal(await rowsOf(t, widths([1]), widths([1])), 0);
  assert.equal(await rowsOf(t, sent('a=1'), sent('a=1')), 0);
  assert.equal(await rowsOf(t, widths([1, 2, 1]), widths([1, 2, 1])), 0);
  assert.equal(await rowsOf(t, got('a=1'), got('a=1')), 0);
  assert.equal(await rowsOf(t, widths([1]), widths([2])), 1);
  assert.equal(await rowsOf(t, widths([1]), widths(['1'])), 1);
  assert.equal(await rowsOf(t, sent('a=1'), sent('a=10')), 1);
});

for (const [name, one, other] of [
  ['a body with other content and the same size', sent('a=1'), sent('a=2')],
  ['the argument of the second call from one line', drawn([['a', 5], ['b', 5]]), drawn([['a', 5], ['c', 5]])], // prettier-ignore
  ['the end of a long value', widths([`${'x'.repeat(5000)}1`]), widths([`${'x'.repeat(5000)}2`])],
  ['the end of a long argument', drawn([[`${'x'.repeat(5000)}1`, 5]]), drawn([[`${'x'.repeat(5000)}2`, 5]])],
  ['an answer with other content and the same size', got('a=1'), got('a=2')],
  ['the order in which one line got its values', widths([1, 2, 1]), widths([1, 1, 2])],
])
  test(`${name}: a difference`, async (t) => {
    assert.notEqual(await rowsOf(t, one, other), 0);
  });
