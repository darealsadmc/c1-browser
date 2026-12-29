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

test('a value that is the name of a field is found, and an ordinary name is not taken for a value', async () => {
  const [found] = (await follow('Segoe Script', JSON.stringify({ fonts: { 'Segoe Script': 1 } }))).holds;
  assert.deepEqual([found.field, found.how, found.sure], ['body fonts.Segoe Script', 'name of a field', true]);
  const [short] = (await follow('Arial', 'v=1&Arial=1')).holds;
  assert.deepEqual([short.field, short.sure], ['body Arial', false]);
  const packed = Buffer.from(JSON.stringify([{ 'Segoe Script': 1 }])).toString('base64');
  assert.equal((await follow('Segoe Script', packed)).holds[0].field, 'body (base64).0.Segoe Script');
  assert.equal((await follow('name', JSON.stringify({ name: 1 }))).holds.length, 0);
  assert.equal((await follow(100, JSON.stringify(Array(200).fill(7)))).holds.length, 0, 'the place in a list');
});

test('a name that was sent twice is looked for as it was sent', async () => {
  assert.equal((await follow('Segoe Script', '{"Segoe Script":1,"Segoe Script":2}')).holds.length, 2);
});
