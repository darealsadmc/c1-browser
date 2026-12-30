// Letters such as ü and я written the older ways: escape(), and btoa() with one byte for each letter.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { decoded, leaves } from '../src/unwrap.js';
import { desk } from './desk.js';
import { AGENT, HOME, Site } from './shop.js';

const WORDS = ['Wortü77abc', 'größe: 5, farbe: weiß', 'Привет, мир', 'año 2026', '100 € я'];
const lastOf = (text) => leaves(text).at(-1).text;

for (const words of WORDS)
  test(`escape() is read back: ${words}`, () => {
    assert.equal(lastOf(JSON.stringify({ d: escape(words) })), words);
    assert.equal(lastOf(`a=1&d=${escape(words).replaceAll('+', '%2B')}`), words);
  });

for (const words of ['Wortü77abc', 'Grüße aus München', 'été à Paris'])
  test(`btoa() of letters of one byte is read back: ${words}`, () => {
    assert.equal(lastOf(JSON.stringify({ d: btoa(words) })), words);
  });

test('a percent sign that escape() did not write stays', () => {
  for (const text of ['100%deal', '50%AB more', '%zz%FC', 'width: 100%FF']) assert.deepEqual(decoded(text), text);
});

test('random bytes are not taken for letters', () => {
  const opened = (size) => {
    const bytes = crypto
      .createHash('shake256', { outputLength: size * 20_000 })
      .update(`${size}`)
      .digest();
    const all = Array.from({ length: 20_000 }, (_, n) => bytes.subarray(n * size, (n + 1) * size).toString('base64'));
    return all.filter((text) => leaves(text).length > 1).length;
  };
  assert.ok(opened(10) < 60, `${opened(10)} of 20,000 with 10 bytes`);
  for (const size of [24, 32]) assert.equal(opened(size), 0, `${size} bytes`);
});

test('find names the place of such a text', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>' });
  const at = site.script(`${HOME}a.js`, 'function a(){}');
  const [one, two] = [escape('Wortü77abc'), btoa('Wortü77abc')];
  site.request(at(1), `${HOME}send`, { method: 'POST', headers: `user-agent: ${AGENT}\n`, body: JSON.stringify({ one, two }) }); // prettier-ignore
  const found = await call('find', { recording: file('old.c1rec', site.end()), text: 'Wortü77abc' });
  assert.deepEqual(
    found.requests.items[0].found_in.map((f) => f.field),
    ['body one (percent)', 'body two (base64)'],
  );
});
