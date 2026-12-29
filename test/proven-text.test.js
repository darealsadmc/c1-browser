// What counts as shown to be readable, and what is measured of the rest.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { judged } from '../src/proven-text.js';
import { ALPHABETS, rates } from './proven-measure.js';

const random = (n, seed = 'a') => crypto.createHash('shake256', { outputLength: n }).update(seed).digest();
const written = (bytes, signs) => [...bytes].map((b) => signs[b % signs.length]).join('');

for (const [name, text] of Object.entries({
  'a user agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  'a renderer': 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
  'an address': 'https://www.example.com/products/list?category=shoes&sort=price&page=2#reviews',
  'a list of fonts': 'Arial,Calibri,Cambria,Comic Sans MS,Consolas,Courier New,Georgia,Segoe UI,Tahoma,Times New Roman',
  'a German sentence': 'Der Browser zeigt die Seite an, wenn alle Teile davon geladen wurden.',
  'a Russian sentence': 'Страница открывается только после того, как загружены все её части.',
  'a Chinese sentence': '这个页面在所有的部分都下载以后才会显示出来，所以你要等一下，我们也不知道为什么。',
  'a language': 'de-DE',
  'a platform': 'MacIntel',
  'a time zone': 'America/New_York',
  'a size': '1920x1080',
  'a moment': '2027-01-05T14:03:22.123Z',
  'one short word': 'light',
  'a date': 'Tue Jan 05 2027 14:03:22 GMT+0100 (Central European Standard Time)',
}))
  test(`readable: ${name}`, () => assert.equal(judged(text).is, 'readable'));

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
for (const [name, text] of Object.entries({
  base64: random(200).toString('base64'),
  hex: random(200).toString('hex'),
  base32: written(random(200), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'),
  'letters and signs': written(random(300), `${LETTERS}!#$%&()*+,-./:;<=>?@[]^_\`{|}~`),
  'bytes as letters': random(200).toString('latin1'),
}))
  test(`not shown to be readable: ${name}`, () => {
    const { is, length, signs, bits, unexplained, limit } = judged(text);
    assert.equal(is, 'unknown');
    assert.ok(length > text.length * 0.8, `${length} of ${text.length}`);
    assert.ok(signs >= 16 && bits > 3.8 && unexplained >= limit.unexplained);
  });

test('only the part that no word explains is measured', () => {
  const token = random(90).toString('base64');
  const { from, to } = judged(`The session of this visitor is ${token} and it ends tomorrow`);
  assert.deepEqual([from, to], [31, 31 + token.length]);
});

test('what is too short to tell is said with its length and the one it would need', () => {
  const { is, length, limit } = judged(random(30).toString('base64'));
  assert.deepEqual([is, length, limit], ['short', 40, { length: 112 }]);
  for (const text of ['a8f3kd', '12e4', 'dead10', '4f2a']) assert.equal(judged(text).is, 'short', text);
  assert.equal(judged('12843').by, 'number');
  assert.equal(judged('ACGT'.repeat(10)).is, 'short');
});

test('hex digits as many as a digest has are neither readable nor packed', () => {
  const token = random(20).toString('hex');
  assert.deepEqual(judged(token), { is: 'digest', digits: 40, as_long_as: 'a SHA-1' });
  assert.equal(judged('3f2b8c1e-94d7-4a60-b1c5-7e08d92fa634').is, 'uuid');
});

// The limits are for 99 of 100. Here is some room, because 400 random texts are few.
test('of random texts few pass as readable, and long ones are noticed', () => {
  for (const [name, signs] of Object.values(ALPHABETS).flatMap(Object.entries)) {
    for (const length of [4, 8, 12, 24, 41]) assert.ok(rates(signs, length, 400).readable < 4, `${name}, ${length}`);
    const { readable, unknown } = rates(signs, 160, 400);
    assert.ok(readable < 1 && unknown > 97, `${name}: ${readable} and ${unknown}`);
  }
});
