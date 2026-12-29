// What a script holds in another way than it is meant, with the place where it begins.
import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { insideCode } from '../src/code-inside.js';
import { rewritten } from '../src/letters.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const VALUE = 'Kq7RtWz93LmXp2';
const JSON_TEXT = JSON.stringify({ v: VALUE, w: 'ü' });
const base64 = (data) => Buffer.from(data).toString('base64');
const HOME = 'https://shop.example/';

for (const [name, written, how] of [
  ['base64', base64(JSON_TEXT), 'inside base64'],
  ['base64 with \\/', base64(`${JSON_TEXT}???>>>`).replaceAll('/', '\\/'), 'inside base64'],
  ['base64 that begins with letters of two bytes', base64(`üя€😀${VALUE}`), 'inside base64'],
  ['gzip in base64', base64(gzipSync(JSON_TEXT)), 'inside base64, gzip'],
  ['hex', Buffer.from(JSON_TEXT).toString('hex'), 'inside hex'],
  ['a list of bytes', `",${[...Buffer.from(JSON_TEXT)].join(', ')},"`, 'inside a list of bytes'],
  ['\\x', VALUE.replace('K', '\\x4b'), 'inside signs that stand for letters'],
  ['\\u in JSON in a script', VALUE.replace('K', '\\\\u004b'), 'inside signs that stand for letters'],
  ['percent signs', `%7B${VALUE.replace('z', '%7a')}`, 'inside percent signs'],
])
  test(`find sees a value in code written as ${name}`, async (t) => {
    const { call, file } = desk(t, { typed: true, mask: false });
    const site = new Site(HOME);
    const code = `var a = "\\n", data = "${written}", b = 1;`;
    site.script(`${HOME}b.js`, code);
    const { code: found } = await call('find', { recording: file('a.c1rec', site.end()), text: VALUE });
    assert.equal(found.total, 1);
    const [{ offset, how: said }] = found.items[0].places;
    assert.equal(said, how);
    const begin = code.indexOf('data = "') + 8;
    assert.ok(offset >= begin && offset < begin + 5, `${offset} is not near ${begin}`);
  });

test('letters of escape() that are no UTF-8', async () => {
  const texts = await Array.fromAsync(insideCode('x = "%FC%u044F"'));
  assert.deepEqual(texts.map((t) => t.text), ['x = "üя"']); // prettier-ignore
});

test('ordinary code holds nothing else', async () => {
  const code = 'const total = values.reduce((sum, value) => sum + value, 0); go(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11);';
  assert.deepEqual(await Array.fromAsync(insideCode(code)), []);
});

test('every place of a rewritten text leads back to where it was written', () => {
  const source = String.raw`a\x41b\u0042\/c`;
  const { text, offsetOf } = rewritten(source);
  assert.equal(text, 'aAbB/c');
  assert.deepEqual([...text, ''].map((_, n) => offsetOf(n)), [0, 1, 5, 6, 12, 14, 15]); // prettier-ignore
});

test('what a header for sign-in holds is found, and not shown', async (t) => {
  const { call, file } = desk(t);
  const site = new Site(HOME);
  const at = site.script(`${HOME}a.js`, 'function a() {}');
  const token = [{ alg: 'none' }, { sub: VALUE }].map((part) => base64(JSON.stringify(part)).replace(/=+$/, ''));
  site.request(at(1), `${HOME}api`, { headers: `authorization: Bearer ${token.join('.')}.\n` });
  const answer = await call('find', { recording: file('a.c1rec', site.end()), text: VALUE.slice(0, 8) });
  assert.equal(answer.requests.total, 1);
  assert.match(answer.requests.items[0].found_in[0].field, /^authorization /);
  assert.ok(!JSON.stringify(answer).includes(VALUE), JSON.stringify(answer));
});
