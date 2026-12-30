// Whose variable a name means, src/by-name.js, where a slot was used in very many contexts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ByName } from '../src/by-name.js';
import { isSame, Ref } from '../src/shadow.js';

const SLOT = 3;
const names = (compare = isSame) => new ByName([], compare);

test('a name means the one context whose slot holds the value', () => {
  const by = names();
  by.wrote(1, SLOT, 'a');
  by.wrote(2, SLOT, 'b');
  assert.deepEqual(by.read('x', SLOT, 'b'), { context: 2, slot: SLOT });
  assert.equal(by.read('y', SLOT, 'c'), undefined);
  assert.equal(by.read('y', SLOT + 1, 'b'), undefined, 'another slot');
});

test('two contexts with the value leave it open, also after it changed', () => {
  const by = names();
  by.wrote(1, SLOT, 'a');
  by.wrote(2, SLOT, 'b');
  assert.equal(by.read('x', SLOT, 'z'), undefined);
  by.wrote(2, SLOT, 'a');
  assert.equal(by.read('x', SLOT, 'a'), undefined);
  assert.equal(by.read('x', SLOT, 'b'), undefined, 'nobody holds it any more');
  by.wrote(1, SLOT, 'c');
  assert.deepEqual(by.read('x', SLOT, 'a'), { context: 2, slot: SLOT });
});

test('0 and -0 are two values, and NaN is one', () => {
  const by = names();
  by.wrote(1, SLOT, 0);
  by.wrote(2, SLOT, -0);
  by.wrote(3, SLOT, NaN);
  assert.equal(by.read('x', SLOT, 0).context, 1);
  assert.equal(by.read('y', SLOT, -0).context, 2);
  assert.equal(by.read('z', SLOT, NaN).context, 3);
});

test('a long text is found by the part of it that is in the trace', () => {
  const by = names();
  const cut = Object.assign(new Ref(7, 'text', 'abc'), { length: 6 });
  by.wrote(1, SLOT, 'abcdef');
  by.wrote(2, SLOT, 'abcd');
  assert.equal(by.read('x', SLOT, cut).context, 1);
  by.wrote(2, SLOT, 'abcxyz');
  assert.equal(by.read('y', SLOT, cut), undefined, 'both could be it');
});

test('a read by name does not look through all contexts', () => {
  const calls = 20_000;
  let compared = 0;
  const by = names((a, b) => {
    compared++;
    return isSame(a, b);
  });
  for (let n = 0; n < calls; n++) {
    by.wrote(n, SLOT, n);
    assert.equal(by.read('x', SLOT, n).context, n);
  }
  assert.ok(compared < 5 * calls, `${compared} values were compared`);
});
