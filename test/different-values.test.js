// How many different values an API gave: two long ones that differ only at their end are two.
import assert from 'node:assert/strict';
import test from 'node:test';
import { differentIn } from '../src/counts.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const picture = (end) => `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(300)}${end}`;

function recording(file, values) {
  const site = new Site();
  const line = site.script('https://cdn.example/a.js', 'function draw(){}');
  for (const value of values) site.read(line(1), 'HTMLCanvasElement', 'toDataURL', value);
  return file('a.c1rec', site.end());
}

for (const [name, values, wanted] of [
  ['short ones', ['a', 'b'], 2],
  ['two equal pictures', [picture('A'), picture('A')], 1],
  ['three pictures that differ at the end', ['A', 'B', 'C'].map(picture), 3],
])
  test(`${name}: slice and probe_map count ${wanted}`, async (t) => {
    const { call, file } = desk(t);
    const from = recording(file, values);
    const [probe] = (await call('probe_map', { recording: from })).items;
    const [row] = (await call('slice', { recording: from, view: 'apis' })).rows;
    assert.deepEqual([probe.different_values, row.values], [wanted, wanted]);
  });

test('the page counts by the digests that come with the events', () => {
  const [one, two] = ['0cc175b9', '92eb5ffe'];
  const count = (...items) => differentIn(items.map(([value, digest]) => ({ value, digest })));
  assert.equal(count(['"data...', one], ['"data...', two], ['"data...', one], ['true']), 3);
  assert.equal(count(['"data...', one], ['"data...']), 1, 'one that is no longer kept');
  assert.equal(count(['"data...'], [undefined]), 1, 'only calls that gave something');
});
