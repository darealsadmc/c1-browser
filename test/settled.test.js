// Before an answer about the open browser is cleaned of secrets, what its pages stored has to be known.
import assert from 'node:assert/strict';
import test from 'node:test';
import { channel } from '../src/channel.js';
import { missingIn, settled } from '../src/settled.js';

const process = (state, lost = 0) => ({ process: 7, state, lost, counting: 0 });

test('a browser that wrote everything out leaves nothing to say', async () => {
  const began = performance.now();
  assert.equal(await settled(() => ({ failed: false, processes: [process('whole'), process('ended')] })), undefined);
  assert.ok(performance.now() - began < 200, 'nobody waits for a moment to pass');
});

test('what is missing is named', () => {
  assert.match(missingIn({ failed: true, processes: [] }), /can no longer write/);
  assert.match(missingIn({ processes: [process('stopped'), process('damaged')] }), /records of 2 processes/);
  assert.match(missingIn({ processes: [process('whole', 3)] }), /3 records were lost/);
});

test('a browser that does not know the order is waited for', async () => {
  assert.match(await settled(async () => undefined), /last moment/);
});

const over = (send) =>
  channel({
    rights: () => ({ level: 'read', pipe: 'p' }),
    connect: async () => ({ closed: new Promise(() => {}), send }),
  });

test('the order also goes through where agents may only read', async () => {
  const asked = [];
  const { written } = over(async (method, params) => {
    asked.push([method, params.order]);
    return { state: JSON.stringify({ parts: [], written: { failed: false, processes: [] } }) };
  });
  assert.deepEqual(await written(), { failed: false, processes: [] });
  assert.deepEqual(asked, [['C1.order', 'written']]);
});

test('a refusal and a closed browser are no answer', async () => {
  const refusing = over(async () => {
    throw new Error('C1 does not take this order');
  });
  assert.equal(await refusing.written(), undefined);
  assert.equal(await channel({ rights: () => ({ level: 'off' }) }).written(), undefined);
});
