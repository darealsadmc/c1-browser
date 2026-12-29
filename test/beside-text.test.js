// What the Code view says of a place on the other side of readable code.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { besideText } = await pageModule('beside-text.js');

test('an exact place needs no words, every other one says what it is', () => {
  assert.equal(besideText({ places: [5], isExact: true, isMade: false }), '');
  assert.equal(besideText({ places: [5, 9], isExact: true, isMade: false }), '2 copies');
  assert.equal(besideText({ places: [5], isExact: false, isMade: false }), 'nearest part');
  assert.equal(
    besideText({ places: [5, 9], isExact: false, isMade: true }),
    '2 copies, written by C1 for what stands there',
  );
  assert.equal(besideText({ places: [], isExact: false, isMade: false }), 'nothing left of it');
});
