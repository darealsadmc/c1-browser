// The name somebody gave a function, wherever a function is said.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fnOf, givenNames, place, setGiven } from '../src/names.js';

const who = { script: 3, url: 'https://a.example/x.js', line: 1, column: 9, fn: '_0x3c', range: [0, 34] };

test('a function is said by the name it was given, in this script and at this place only', (t) => {
  t.after(() => setGiven([]));
  assert.equal(fnOf(who), '_0x3c');
  setGiven([{ script: 3, start: 0, name: 'sendEvent' }]);
  assert.equal(fnOf(who), 'sendEvent');
  assert.match(place(who), /^sendEvent /);
  assert.equal(fnOf({ ...who, script: 4 }), '_0x3c');
  assert.equal(fnOf({ ...who, range: [40, 60] }), '_0x3c');
  assert.equal(fnOf({ ...who, range: undefined, fn: '' }), '(anonymous)');
});

test('the same names again are no change', (t) => {
  t.after(() => setGiven([]));
  const name = (script, called) => ({ script, start: 0, name: called });
  setGiven([name(3, 'sendEvent')]);
  const before = givenNames();
  setGiven([name(3, 'sendEvent')]);
  assert.equal(givenNames(), before);
  for (const other of [[name(3, 'other')], [name(4, 'other')], [name(4, 'other'), name(3, 'sendEvent')], []]) {
    const last = givenNames();
    setGiven(other);
    assert.notEqual(givenNames(), last, JSON.stringify(other));
  }
});
