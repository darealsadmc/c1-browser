// Back and forward on the C1 page.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { Trail } = await pageModule('trail.js');
const walk = (...keys) => {
  const trail = new Trail();
  for (const key of keys) trail.go({ key });
  return trail;
};

test('back and forward lead through the places in order, and a new way ends what was ahead', () => {
  const trail = walk('a', 'b', 'c');
  assert.equal(trail.turn(-1).key, 'b');
  assert.equal(trail.turn(-1).key, 'a');
  assert.equal(trail.turn(-1), undefined);
  assert.equal(trail.now.key, 'a', 'a step that is not there changes nothing');
  assert.equal(trail.turn(2).key, 'c');
  trail.turn(-1);
  trail.go({ key: 'd' });
  assert.equal(trail.canTurn(1), false);
  assert.equal(trail.turn(-1).key, 'b');
});

test('the same place again is no step, and comes back as it was left', () => {
  const trail = walk('a', 'b', 'b');
  trail.stay({ top: 900 });
  trail.go({ key: 'c' });
  assert.deepEqual(trail.turn(-1), { key: 'b', top: 900 });
  assert.equal(trail.turn(-1).key, 'a');
});

test('the list holds each last place once, with the steps to it', () => {
  const trail = walk('a', 'b', 'a', 'c');
  assert.deepEqual(trail.last().map(({ place, way }) => [place.key, way]), [['a', -1], ['b', -2]]); // prettier-ignore
  assert.equal(trail.turn(trail.last()[1].way).key, 'b');
  assert.deepEqual(trail.last().map(({ place, way }) => [place.key, way]), [['c', 2], ['a', 1]]); // prettier-ignore
  assert.equal(walk(...Array.from({ length: 500 }, (_, n) => String(n))).last(1000).length, 199);
});
