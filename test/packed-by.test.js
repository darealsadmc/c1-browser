// Which function packed a request: what the answer may not say.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import zlib from 'node:zlib';
import { Flows, PACKING } from '../src/flows.js';
import { readable, stateOf } from '../src/unwrap.js';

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
  test(`a body is not called readable: ${name}`, () => {
    assert.deepEqual(readable(JSON.stringify({ d: value }))?.closed, ['d']);
  });

// `calls`: [name, what it gave, what it was given, function, kinds of that], in the order in which they ran.
async function packedBy(calls, upload) {
  const items = calls.map(([name, , , fn], n) => ({
    ...{
      id: n + 1,
      kind: 'take',
      group: /^Crypto\./.test(name) ? 'Crypto' : PACKING,
      how: 'called',
      name,
      page: 'P',
      at: n * 10,
    },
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
  const raws = new Map(calls.map(([, value, args, , kinds], n) => [n + 1, { value, kind: typeof value, args, kinds }]));
  const pages = new Map([['P', { url: 'https://a.test/' }]]);
  const bodies = new Map([[id, { upload: Buffer.from(upload), body: Buffer.alloc(0) }]]);
  const { packed } = await new Flows({ items, raws, pages, bodies }).of(id);
  return { ...packed, by: packed.steps.map((s) => s.who.fn) };
}
const text = JSON.stringify({ secret: 'value of the payload' });

test('the options of a call are no data that somebody had to make', async () => {
  const sealed = bytes.subarray(0, 120);
  const options = JSON.stringify({ name: 'AES-GCM', iv: '[object]' });
  const chain = (given, kinds) => [
    ['JSON.stringify', text, [], 'pack'],
    ['SubtleCrypto.encrypt', sealed, [given, Buffer.from(text)], 'pack', kinds],
    ['Window.btoa', sealed.toString('base64'), [sealed.toString('latin1')], 'send'],
  ];
  const upload = sealed.toString('base64');
  const packed = await packedBy(chain(options, ['json', 'object Uint8Array']), upload);
  assert.deepEqual([packed.sure, packed.by], [true, ['pack', 'pack', 'send']]);
  // What stands in them is asked about all the same.
  const held = JSON.stringify({ additionalData: hex });
  assert.equal((await packedBy(chain(held, ['json', 'object Uint8Array']), upload)).sure, false);
  assert.equal((await packedBy(chain(held.slice(0, -5), ['json', 'object Uint8Array']), upload)).sure, false);
});

test('a chain is followed back to the call that began it', async () => {
  const letters = Buffer.from(text).toString('base64');
  const calls = [
    ['JSON.stringify', text, [], 'collect'],
    ['Window.btoa', letters, [text], 'letters'],
  ];
  const { sure, by, state, fields } = await packedBy(calls, JSON.stringify({ d: letters }));
  assert.deepEqual([sure, by, state], [true, ['collect', 'letters'], 'packed']);
  assert.deepEqual(fields.map((f) => [f.at, f.steps, f.missing]), [['d', [1, 2], []]]); // prettier-ignore
});

test('what made a small field is not given as what packed the payload', async () => {
  const nonce = crypto.createHash('sha512').update('nonce').digest().subarray(0, 18);
  const calls = [
    ['JSON.stringify', text, [], 'collect'],
    ['Window.btoa', nonce.toString('base64'), [nonce.toString('latin1')], 'nonce'],
  ];
  const said = await packedBy(calls, JSON.stringify({ fp: base64, nonce: nonce.toString('base64') }));
  assert.deepEqual([said.sure, said.by, said.state], [false, [], 'unknown']);
  assert.deepEqual(said.fields.map((f) => [f.at, f.steps]), [['fp', []], ['nonce', [2]]]); // prettier-ignore
  assert.deepEqual(said.why.map((w) => [w.at, w.length]), [['fp', 800]]); // prettier-ignore
});

test('a start value in front of the encrypted bytes does not end the way back', async () => {
  const [start, closed] = [bytes.subarray(0, 12), bytes.subarray(12, 90)];
  const both = Buffer.concat([start, closed]);
  const calls = [
    ['JSON.stringify', text, [], 'collect'],
    ['TextEncoder.encode', Buffer.from(text), [text], 'collect'],
    ['SubtleCrypto.encrypt', closed, [{}, {}, Buffer.from(text)], 'lock'],
    ['Window.btoa', both.toString('base64'), [both.toString('latin1')], 'letters'],
  ];
  const body = JSON.stringify({ d: both.toString('base64') });
  const { by, sure, fields, state } = await packedBy(calls, body);
  assert.deepEqual(by, ['collect', 'collect', 'lock', 'letters']);
  // Nobody saw where the first 12 bytes came from, so it is not sure.
  assert.deepEqual([sure, state, fields[0].missing], [false, 'unknown', [{ from: 0, to: 12, of: 90, given_to: 4 }]]);
  const known = await packedBy([['Crypto.getRandomValues', start, [], 'lock'], ...calls], body);
  assert.deepEqual([known.sure, known.state, known.fields[0].missing[0].made_by], [true, 'packed', 1]);
});

test('many small fields do not hide the function that began', async () => {
  const parts = Array.from({ length: 14 }, (_, n) => Buffer.from(`part number ${n} of the page`));
  const calls = [
    ['JSON.stringify', text, [], 'collect'],
    ...parts.map((p, n) => ['Window.btoa', p.toString('base64'), [p.toString('latin1')], `part${n}`]),
    ['Window.btoa', Buffer.from(text).toString('base64'), [text], 'letters'],
  ];
  const body = { d: Buffer.from(text).toString('base64'), parts: parts.map((p) => p.toString('base64')) };
  const { by, sure, fields } = await packedBy(calls, JSON.stringify(body));
  assert.deepEqual([by, sure, fields.length], [['collect', 'letters'], true, 15]);
});

test('what a call was given and nobody made is said', async () => {
  // Bytes that code of the page packed, and then only btoa of the browser.
  const calls = [['Window.btoa', base64, [bytes.toString('latin1')], 'letters']];
  const { sure, state, by, fields } = await packedBy(calls, JSON.stringify({ d: base64 }));
  assert.deepEqual([sure, state, by], [false, 'unknown', ['letters']]);
  const [{ given_to: call, to, why }] = fields[0].missing;
  assert.deepEqual([call, to, why.length], [1, 600, 600]);
});

test('the states of a body, with numbers', () => {
  const inside = zlib.gzipSync(text).toString('base64');
  assert.deepEqual(
    stateOf('{"name":"a person","agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}').state,
    'readable',
  );
  const { state, packed } = stateOf(JSON.stringify({ d: Buffer.from(text).toString('base64'), e: 1 }));
  assert.deepEqual([state, packed], ['packed', [{ at: 'd', how: ['base64', 'JSON'] }]]);
  const { why } = stateOf(JSON.stringify({ list: bytes.join() }));
  const [{ at, numbers, least, limit }] = why;
  assert.deepEqual([why.length, at, numbers, least, limit], [1, 'list', 600, 0, { numbers: 32 }]);
  // It opens as a whole, but C1 is not told here that it is compressed.
  assert.deepEqual([stateOf(inside).state, stateOf(inside).undecided[0].length], ['undecided', inside.length]);
});

test('a hundred packed fields are all looked at, and those that are not listed are counted', async () => {
  const inside = Array.from({ length: 100 }, (_, n) => crypto.createHash('shake256', { outputLength: 96 }).update(`${n}`).digest()); // prettier-ignore
  const calls = inside.map((b) => ['Window.btoa', b.toString('base64'), [b.toString('latin1')], 'letters']);
  const body = JSON.stringify(Object.fromEntries(inside.map((b, n) => [`k${n}`, b.toString('base64')])));
  const { sure, fields, left, state, why } = await packedBy([...calls, ['JSON.stringify', body, [], 'collect']], body);
  // The bytes that btoa was given came from code of the page.
  assert.deepEqual([sure, state, why.length, fields.length, left], [false, 'unknown', 100, 40, 61]);
  const { by } = await packedBy([['JSON.stringify', body, [], 'collect']], body);
  assert.deepEqual(by, ['collect']);
});

test('a body in which nothing is known is told from one with a short value beside others', () => {
  const of = (body) => stateOf(JSON.stringify(body));
  assert.deepEqual([of({ id: 'a8f3kd' }).state, of({ id: 'a8f3kd' }).isAllUndecided], ['undecided', true]);
  const { state, isAllUndecided, undecided } = of({ id: 'a8f3kd', width: 1920 });
  assert.deepEqual([state, isAllUndecided, undecided.length], ['undecided', undefined, 1]);
});
