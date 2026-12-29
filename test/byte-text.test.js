// The spellings in which sites write bytes, and what must not be taken for one.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import zlib from 'node:zlib';
import { decoded, leaves, leavesLater, leavesNow, readable } from '../src/unwrap.js';

const TEXT = JSON.stringify({ value: 'only-in-this-body-71', more: 'x'.repeat(90) });
const base64 = Buffer.from(TEXT).toString('base64');
const numbers = [...Buffer.from(TEXT)];
const inLines = (end) => base64.match(/.{1,76}/g).join(end);
const pairs = (before, between) => numbers.map((n) => before + n.toString(16).padStart(2, '0')).join(between);
const twice = (pack) => pack(pack(TEXT)).toString('base64');
const SPELLINGS = {
  'base64 in lines': inLines('\r\n'),
  'base64 in lines with one at the end': `${inLines('\n')}\n`,
  'base64 between points': `v1.${base64}.end`,
  'base64 between points in a form': `a=1&t=${encodeURIComponent(`v1.${base64}.end`)}`,
  'base64 behind a word': `Bearer ${base64}`,
  'two of them': `${Buffer.from('nothing to see here').toString('base64')}|${base64}`,
  'a list of numbers': JSON.stringify(numbers),
  'an object with numbered keys': JSON.stringify(new Uint8Array(numbers)),
  'a list with a name': JSON.stringify({ d: { type: 'Buffer', data: numbers } }),
  'numbers with commas': String(numbers),
  'numbers with a sign': JSON.stringify([...new Int8Array(numbers)]),
  'hex with 0x': `0x${pairs('', '')}`,
  'a list of hex': pairs('0x', ', '),
  'hex as in a script': pairs('\\x', ''),
  'hex with spaces': pairs('', ' '),
  'gzip twice': twice(zlib.gzipSync),
  'deflate twice': twice(zlib.deflateSync),
  'gzip between points': `v1.${zlib.gzipSync(TEXT).toString('base64')}.end`,
};
const holds = (list) => list.some(({ at, text }) => at.endsWith('value') && text === 'only-in-this-body-71');

for (const [name, text] of Object.entries(SPELLINGS)) {
  test(`opened: ${name}`, async () => {
    assert.ok(holds(await leavesLater(text)), 'for who can wait');
    assert.ok(holds(leavesNow(text, (_, bytes) => zlib.unzipSync(bytes))), 'at once');
    if (!/gzip|deflate/.test(name)) assert.ok(JSON.stringify(decoded(text)).includes('only-in-this-body-71'));
  });
}

test('what stands around an opened piece is kept', () => {
  assert.deepEqual(decoded(`v1.${b('hello hello hello')}.end`), {
    '(base64 inside)': ['v1.', 'hello hello hello', '.end'],
  });
});
const b = (text) => Buffer.from(text).toString('base64');

test('a plus in a form is a space, except in base64 that was sent as it is', () => {
  const coded = b('>>>?only-in-this-body-71?>>>~~~');
  assert.ok(coded.includes('+'));
  const inside = leaves(`a=1&d=${coded}`).find((l) => l.at === 'd (base64)');
  assert.equal(inside.text, '>>>?only-in-this-body-71?>>>~~~');
  assert.deepEqual(decoded('q=hello+world+and+everybody&b=%2B+x'), { q: 'hello world and everybody', b: '+ x' });
  const locked = crypto.createHash('sha512').update('x').digest('base64');
  assert.ok(locked.includes('+'));
  assert.deepEqual(readable(`a=1&d=${locked}`), { as: 'form', closed: ['d'] });
});

test('ordinary texts stay as they are', () => {
  const PLAIN = [
    'https://cdn.example/static/chunks/pages/checkout-6f1c9b2ad3e4f501.js?v=20260101',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    'document.addEventListener("DOMContentLoaded", initialiseEverything)',
    'GA1.2.1234567890.1700000000',
    'aVeryLongNameOfAField=.5',
    '12,34,56',
    'aa:bb:cc:dd:ee:ff',
  ];
  for (const text of PLAIN) {
    const list = leaves(text);
    assert.ok(!list.some((l) => l.sealed || /inside|hex|bytes|base64/.test(l.at)), `${text}: ${JSON.stringify(list)}`);
  }
  const widths = leaves({ widths: [120, 133, 140, 151, 160, 171, 180, 199] });
  assert.deepEqual(widths.map((l) => l.at), [0, 1, 2, 3, 4, 5, 6, 7].map((n) => `widths.${n}`)); // prettier-ignore
});

test('what cannot be opened is named', () => {
  const bytes = crypto.createHash('sha512').update('x').digest();
  const locked = bytes.toString('base64');
  assert.deepEqual(readable(JSON.stringify({ a: `v1.${locked}.end`, b: 1 })), { as: 'JSON', closed: ['a'] });
  assert.deepEqual(readable(JSON.stringify({ a: `0x${bytes.toString('hex').slice(2)}` })).closed, ['a']);
  assert.deepEqual(readable(JSON.stringify({ list: [...bytes] })).closed, [], 'a list can be just numbers');
  assert.deepEqual(leaves({ list: [...bytes] }).filter((l) => l.numbers).map((l) => l.at), ['list']); // prettier-ignore
});
