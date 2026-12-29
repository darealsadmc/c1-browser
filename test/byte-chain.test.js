// Chains of steps over bytes, against what Node makes of the same bytes.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import zlib from 'node:zlib';
import { fittingSteps, readChain, runChain, sayChain, STEP_LIST } from '../src/byte-chain.js';

const run = async (input, chain) => runChain(Buffer.from(input), readChain(chain));
const text = async (input, chain) => {
  const { bytes, error } = (await run(input, chain)).at(-1);
  return error ? `error: ${error}` : Buffer.from(bytes).toString();
};

test('a packed, mixed and wrapped value comes back step by step', async () => {
  const key = Buffer.from('k3y');
  const packed = zlib.gzipSync('{"a":[1,2]}').map((b, n) => b ^ key[n % 3]);
  const steps = await run(packed.toString('base64url'), 'base64 | xor "k3y" | gunzip | json');
  assert.deepEqual(steps.map((s) => s.name), ['base64', 'xor', 'gunzip', 'json']); // prettier-ignore
  assert.deepEqual(JSON.parse(Buffer.from(steps[3].bytes)), { a: [1, 2] });
  assert.equal(await text('hi', 'xor 0x01ff | xor 01ff'), 'hi');
});

test('every step gives what others give for it', async () => {
  const rc4 = 'bbf316e8d940af0ad3'; // "Plaintext" with "Key", from the RC4 article of Wikipedia
  assert.equal(await text('Plaintext', 'rc4 "Key" | to-hex'), rc4);
  assert.equal(await text(rc4, 'hex | rc4 "Key"'), 'Plaintext');
  assert.equal(await text('a b', `digest sha256`), crypto.createHash('sha256').update('a b').digest('hex'));
  assert.equal(await text('a b', `digest MD5`), crypto.createHash('md5').update('a b').digest('hex'));
  assert.equal(await text('a%20b+c%C3%A4', 'percent'), 'a b cä');
  assert.equal(await text('a bä', 'to-percent'), 'a%20b%C3%A4');
  assert.equal(await text('[104, 105, -1]', 'numbers | slice 0 -1'), 'hi');
  assert.equal(await text(Buffer.from('hi ä', 'utf16le'), 'utf16'), 'hi ä');
  assert.equal(await text('Ã¤', 'latin1'), 'ä');
  assert.equal(await text('abc', 'reverse | add 01 | sub 01'), 'cba');
  assert.equal(await text(zlib.deflateRawSync('raw'), 'inflate'), 'raw');
  const floats = Buffer.from(new Float32Array([1.5, -0.1]).buffer);
  assert.equal(await text(floats, 'f32'), '1.5\n-0.100000001');
  assert.equal(await text(Buffer.from([0, 0, 1, 2]), 'u32 be'), '258');
});

test('base64 in the alphabet of a script goes both ways', async () => {
  const own = 'zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA9876543210-_';
  const made = await text('hello there', `to-base64 ${own}`);
  assert.notEqual(made, Buffer.from('hello there').toString('base64'));
  assert.equal(await text(made, `base64 ${own}`), 'hello there');
  assert.match(await text(made, 'base64 abc'), /64 different letters/);
});

test('a JWT is opened, with a payload that is no JSON as text', async () => {
  const part = (v) => Buffer.from(v).toString('base64url');
  const jwt = `${part('{"alg":"none"}')}.${part('{"sub":7}')}.${part('sig')}`;
  assert.deepEqual(JSON.parse(await text(jwt, 'jwt')), { header: { alg: 'none' }, payload: { sub: 7 }, signature: '736967' }); // prettier-ignore
  assert.equal(await text('a.b.c', 'jwt'), 'error: This is no JWT');
});

test('a step that does not fit ends the chain and says why', async () => {
  const steps = await run('zz', 'to-hex | nothing | hex');
  assert.deepEqual(steps.map((s) => s.error), [undefined, 'There is no such step']); // prettier-ignore
  assert.match(await text('abc', 'f32'), /3 bytes are not a list of 4/);
  assert.match(await text('abc', 'xor'), /bytes in hex/);
  assert.match(await text('abc', 'reverse 7'), /Nothing can stand behind/);
  assert.match(await text('abc', 'constructor'), /no such step/);
  assert.match(await text('abc', 'gunzip'), /not gzip/);
});

test('a chain is read as it is written', () => {
  const chain = 'base64 | xor "a|b" | slice 4 -2 | json';
  assert.equal(sayChain(readChain(chain)), chain);
  assert.deepEqual(readChain(' | hex |'), [{ name: 'hex', word: '' }]);
  assert.ok(STEP_LIST.every((s) => s.about));
});

test('only steps that work are offered', async () => {
  const fit = (value) => fittingSteps(Buffer.from(value));
  assert.deepEqual(await fit(zlib.gzipSync('x')), ['gunzip']);
  assert.deepEqual(await fit(zlib.deflateSync('x')), ['inflate']);
  assert.deepEqual(await fit('{"a":1}'), ['json']);
  assert.deepEqual(await fit('[1,2,3,4]'), ['json', 'numbers']);
  assert.deepEqual(await fit('68656c6c6f'), ['hex', 'base64']);
  assert.deepEqual(await fit('a plain sentence'), []);
});

test('JSON is laid out with every digit and every member that was sent', async () => {
  const sent = '{"id":12345678901234567890,"p":1.10,"a":1,"a":2,"2":[],"1":[{},"\\u0061"]}';
  const lines = ['{', '  "id": 12345678901234567890,', '  "p": 1.10,', '  "a": 1,', '  "a": 2,', '  "2": [],', '  "1": [', '    {},', '    "a"', '  ]', '}']; // prettier-ignore
  assert.equal(await text(sent, 'json'), lines.join('\n'));
  const plain = { a: [1, { b: null, c: 'x"y' }], d: {}, e: [[]], f: 'é' };
  assert.equal(await text(JSON.stringify(plain), 'json'), JSON.stringify(plain, null, 2));
  const part = (value) => Buffer.from(value).toString('base64url');
  const token = `${part('{"alg":"none"}')}.${part('{"sub":9007199254740993}')}.${part('sig')}`;
  assert.match(await text(token, 'jwt'), /"sub": 9007199254740993\n/);
});
