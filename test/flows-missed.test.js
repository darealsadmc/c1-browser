// Values that were sent and are not found, or not said to be left out.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { Flows } from '../src/flows.js';

const AGENT = 'Mozilla/5.0 (Windows NT 10.0) Test';
async function follow(value, body) {
  const read = { id: 1, kind: 'take', group: 'Browser and device', how: 'read', name: 'Thing.value', at: 1 };
  const send = { id: 2, kind: 'send', url: 'https://t.test/', at: 9, done: true, took: 5, sent: body.length };
  const upload = Buffer.from(body);
  return new Flows({
    items: [read, send].map((item) => ({ ...item, page: 'P', stack: [] })),
    raws: new Map([[1, { value, kind: typeof value }]]),
    pages: new Map([['P', { url: 'https://a.test/' }]]),
    bodies: new Map([[2, { upload, body: Buffer.alloc(0) }]]),
  }).of(2);
}

test('a value among a few others is found', async () => {
  assert.equal((await follow(AGENT, JSON.stringify({ list: [1, 2, 3], agent: AGENT }))).holds.length, 1);
});

const behind = (length) => JSON.stringify({ list: Array.from({ length }, (_, n) => n), agent: AGENT });
test('a value behind thousands of others is found, and when there are too many the answer says so', async () => {
  const { holds, cut } = await follow(AGENT, behind(6000));
  assert.deepEqual([holds.map((h) => h.field), cut], [['body agent'], undefined]);
  const over = await follow(AGENT, behind(100_001));
  assert.deepEqual([over.holds.length, over.cut], [0, true]);
});

test('the digest of a number is known like that of a text', async () => {
  const digest = crypto.createHash('md5').update('1.7647058823529411').digest('hex');
  assert.equal((await follow(1.7647058823529411, JSON.stringify({ ratio: digest }))).holds.length, 1);
});
