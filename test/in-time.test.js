import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { inTime } from './in-time.js';

const endless = () => vm.runInNewContext('for (;;);', {}, { timeout: 1 });

test('a program that ran out of time is run once more from its beginning, and has longer', () => {
  const tries = [];
  const answer = inTime((timeout) => {
    tries.push(timeout);
    return tries.length === 1 ? endless() : 'done';
  });
  assert.equal(answer, 'done');
  assert.deepEqual(tries, [2000, 20_000]);
});

test('one that never ends, and every other error, is told', () => {
  assert.throws(() => inTime(endless), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
  let tries = 0;
  const throwing = () => {
    tries++;
    throw new TypeError('its own');
  };
  assert.throws(() => inTime(throwing), TypeError);
  assert.equal(tries, 1);
});
