// What a formula gives when only the recording can say it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate, num, UNKNOWN } from '../src/formula.js';
import { Ref } from '../src/shadow.js';

const at = (f, ...said) => evaluate(f, { variable: () => new Ref(1, 'object'), known: new Map(said) });

test('a call that gave nothing is known to have given undefined', () => {
  const call = ['invoke', ['var', 'f'], num(undefined)];
  for (const v of [undefined, null, 0, '']) assert.equal(at(call, [JSON.stringify(call), v]), v);
  assert.equal(at(call), UNKNOWN);
});

test('whether an object equals a number or a text is asked of the recording', () => {
  for (const sign of ['==', '!='])
    for (const v of [0, '']) {
      const f = [sign, num(v), ['var', 'o']];
      assert.equal(at(f), UNKNOWN);
      assert.equal(at(f, [JSON.stringify(f), true]), true);
    }
  assert.equal(at(['==', ['var', 'o'], num(null)]), false);
  assert.equal(at(['!==', ['var', 'o'], num(0)]), true);
});
