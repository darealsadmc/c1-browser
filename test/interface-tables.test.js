// The tables of the C1 page: code compiled again is one row (V8 compiles an equal text once), and columns somebody
// chose stay. In our own browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/a.js"></script>'],
  '/a.js': [
    'text/javascript',
    `for (const n of [101, 202, 303, 303]) eval('var made' + n + '=' + n + ';navigator.language;[made' + n + '].map(String)');`,
  ],
};
const press = (text) =>
  `[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(${JSON.stringify(text)})).click()`;
const table = `[...document.querySelectorAll('#view .row')].map((r) => [...r.children].map((c) => c.innerText).join(' '))`;
const heads = `[...document.querySelectorAll('#view .head button')].map((b) => b.innerText)`;
const detail = `document.getElementById('detail').innerText`;

// Wide enough for every column that is there without being asked for.
async function open(t) {
  const home = await serve(t, SITE);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  await browser.open(`${home}/`);
  return { browser, c1: await browser.open('chrome://c1/#Scripts') };
}

test(
  'the same code compiled again is one row, and its details say what differs',
  { skip, timeout: 60000 },
  async (t) => {
    const { c1 } = await open(t);
    const rows = await until('the row', () => c1(table), (r) => r.some?.((s) => /3\/3/.test(s))); // prettier-ignore
    assert.equal(rows.filter((r) => /\beval\b/.test(r)).length, 1);
    await c1(`[...document.querySelectorAll('.row')].find((r) => /3\\/3/.test(r.innerText)).click()`);
    const text = await until('the differences', () => c1(detail), (s) => /Differences/.test(s)); // prettier-ignore
    assert.match(text, /Compiled 3 times, 3 different texts/);
    assert.match(text, /Differences \(2 in 3 tokens\)/);
    assert.match(text, /made101\s+made303/);
    await c1(press('Compilations'));
    await until('all of them', () => c1(table), (r) => r.filter((s) => /\beval\b/.test(s)).length === 3); // prettier-ignore
  },
);

test('a chosen column stays, also on the next page', { skip, timeout: 60000 }, async (t) => {
  const { browser, c1 } = await open(t);
  await until('the table', () => c1(heads), (h) => h.length > 3); // prettier-ignore
  await c1(press('Columns'));
  const box = (name) => `[...document.querySelectorAll('#menu label')].find((l) => l.textContent === '${name}')`;
  await c1(`${box('URL')}.querySelector('input').click()`);
  await c1(`${box('Kind')}.querySelector('input').click()`);
  const isRight = (h) => h.includes('URL') && !h.includes('Kind');
  await until('the change', () => c1(heads), isRight);
  const next = await browser.open('chrome://c1/#Scripts');
  await until('the same there', () => next(heads), (h) => h.length > 3 && isRight(h)); // prettier-ignore
});
