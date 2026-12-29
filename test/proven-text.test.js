// What counts as shown to be readable, and what is measured of the rest.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { notProven } from '../src/proven-text.js';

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
  'a digest': random(32).toString('hex'),
  'a UUID': '3f2b8c1e-94d7-4a60-b1c5-7e08d92fa634',
  'a date': 'Tue Jan 05 2027 14:03:22 GMT+0100 (Central European Standard Time)',
}))
  test(`readable: ${name}`, () => assert.equal(notProven(text), null));

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
for (const [name, text] of Object.entries({
  base64: random(200).toString('base64'),
  hex: random(200).toString('hex'),
  base32: written(random(200), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'),
  'letters and signs': written(random(200), `${LETTERS}!#$%&()*+,-./:;<=>?@[]^_\`{|}~`),
  'bytes as letters': random(200).toString('latin1'),
}))
  test(`not shown to be readable: ${name}`, () => {
    const { length, signs, bits, unexplained, limit } = notProven(text);
    assert.ok(length > text.length * 0.8, `${length} of ${text.length}`);
    assert.ok(signs >= 16 && bits > 3.8 && unexplained >= limit.unexplained);
  });

test('only the part that no word explains is measured', () => {
  const token = random(60).toString('base64');
  const { from, to } = notProven(`The session of this visitor is ${token} and it ends tomorrow`);
  assert.deepEqual([from, to], [31, 31 + token.length]);
});
