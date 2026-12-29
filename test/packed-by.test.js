// Which function packed a request: what the answer may not say.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { Flows, PACKING } from '../src/flows.js';
import { readable } from '../src/unwrap.js';

const bytes = crypto.createHash('shake256', { outputLength: 600 }).update('payload').digest();
const base64 = bytes.toString('base64');
const hex = bytes.toString('hex');
const SIGNS = '!#$%&()*,-./:;<=>?@[]^_`{|}~ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklm';

for (const [name, value] of Object.entries({
  'a version and a colon in front': `v2:${base64}`,
  'hex behind a start value and a colon': `${hex.slice(0, 32)}:${hex}`,
  'numbers with commas': bytes.join(),
  'an alphabet of its own': [...bytes].map((b) => SIGNS[b % 64]).join(''),
}))
  test(`a body is not called readable: ${name}`, { todo: 'Function that packs the payload' }, () => {
    assert.deepEqual(readable(JSON.stringify({ d: value }))?.closed, ['d']);
  });

// `calls`: [name, what it gave, what it was given, function], in the order in which they ran.
async function packedBy(calls, upload) {
  const items = calls.map(([name, , , fn], n) => ({
    ...{ id: n + 1, kind: 'take', group: PACKING, how: 'called', name, page: 'P', at: n * 10 },
    ...{ who: { url: 'https://a.test/x.js', fn }, stack: [] },
  }));
  const id = items.length + 1;
  items.push({
    id,
    kind: 'send',
    url: 'https://t.test/',
    page: 'P',
    at: id * 10,
    done: true,
    took: 5,
    sent: upload.length,
    stack: [],
  });
  const raws = new Map(calls.map(([, value, args], n) => [n + 1, { value, kind: typeof value, args }]));
  const pages = new Map([['P', { url: 'https://a.test/' }]]);
  const bodies = new Map([[id, { upload: Buffer.from(upload), body: Buffer.alloc(0) }]]);
  const { packed } = await new Flows({ items, raws, pages, bodies }).of(id);
  return { sure: packed.sure, by: packed.steps.map((s) => s.who.fn) };
}
const text = JSON.stringify({ secret: 'value of the payload' });

test('a chain is followed back to the call that began it', async () => {
  const letters = Buffer.from(text).toString('base64');
  const calls = [
    ['JSON.stringify', text, [], 'collect'],
    ['Window.btoa', letters, [text], 'letters'],
  ];
  assert.deepEqual(await packedBy(calls, JSON.stringify({ d: letters })), { sure: true, by: ['collect', 'letters'] });
});

test(
  'what made a small field is not given as what packed the payload',
  { todo: 'Function that packs the payload' },
  async () => {
    const nonce = bytes.subarray(0, 18);
    const calls = [
      ['JSON.stringify', text, [], 'collect'],
      ['Window.btoa', nonce.toString('base64'), [nonce.toString('latin1')], 'nonce'],
    ];
    const { sure, by } = await packedBy(calls, JSON.stringify({ fp: base64, nonce: nonce.toString('base64') }));
    assert.ok(!sure || !by.includes('nonce'), `sure: ${sure}, by ${by}`);
  },
);

test(
  'a start value in front of the encrypted bytes does not end the way back',
  { todo: 'Function that packs the payload' },
  async () => {
    const [start, closed] = [bytes.subarray(0, 12), bytes.subarray(12, 90)];
    const both = Buffer.concat([start, closed]);
    const calls = [
      ['JSON.stringify', text, [], 'collect'],
      ['TextEncoder.encode', Buffer.from(text), [text], 'collect'],
      ['SubtleCrypto.encrypt', closed, [{}, {}, Buffer.from(text)], 'lock'],
      ['Window.btoa', both.toString('base64'), [both.toString('latin1')], 'letters'],
    ];
    const { by } = await packedBy(calls, JSON.stringify({ d: both.toString('base64') }));
    assert.deepEqual(by, ['collect', 'collect', 'lock', 'letters']);
  },
);

test('many small fields do not hide the function that began', { todo: 'Function that packs the payload' }, async () => {
  const parts = Array.from({ length: 14 }, (_, n) => Buffer.from(`part number ${n} of the page`));
  const calls = [
    ['JSON.stringify', text, [], 'collect'],
    ...parts.map((p, n) => ['Window.btoa', p.toString('base64'), [p.toString('latin1')], `part${n}`]),
    ['Window.btoa', Buffer.from(text).toString('base64'), [text], 'letters'],
  ];
  const body = { d: Buffer.from(text).toString('base64'), parts: parts.map((p) => p.toString('base64')) };
  assert.ok((await packedBy(calls, JSON.stringify(body))).by.includes('collect'));
});
