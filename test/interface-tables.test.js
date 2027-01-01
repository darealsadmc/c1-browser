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
    await c1(`[...document.querySelectorAll('#view .row')].find((r) => /3\\/3/.test(r.innerText)).click()`);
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
  await c1(`document.querySelector('#view [aria-label="Columns"]').click()`);
  const box = (name) => `[...document.querySelectorAll('#menu label')].find((l) => l.textContent === '${name}')`;
  await c1(`${box('URL')}.querySelector('input').click()`);
  await c1(`${box('Kind')}.querySelector('input').click()`);
  const isRight = (h) => h.includes('URL') && !h.includes('Kind');
  await until('the change', () => c1(heads), isRight);
  const next = await browser.open('chrome://c1/#Scripts');
  await until('the same there', () => next(heads), (h) => h.length > 3 && isRight(h)); // prettier-ignore
});

test('columns that are switched on leave the others their room', { skip, timeout: 60000 }, async (t) => {
  const { browser } = await open(t);
  const c1 = await browser.open('chrome://c1/#Network');
  await until('the table', () => c1(heads), (h) => h.includes('Path')); // prettier-ignore
  await c1(`document.querySelector('#view [aria-label="Columns"]').click()`);
  const box = (name) => `[...document.querySelectorAll('#menu label')].find((l) => l.textContent === '${name}')`;
  for (const name of ['Content-Type', 'Server']) await c1(`${box(name)}.querySelector('input').click()`);
  await until('the change', () => c1(heads), (h) => h.includes('Server')); // prettier-ignore
  const widths = await c1(
    `[...document.querySelectorAll('#view .head button')].map((b) => [b.innerText, b.getBoundingClientRect().width])`,
  );
  for (const [name, width] of widths) assert.ok(width >= 50, `${name}: ${width}`);
  const rows = await c1(table);
  assert.ok(rows.some((r) => / \/a\.js /.test(r) && /text\/javascript/.test(r)), JSON.stringify(rows)); // prettier-ignore
});

test('the menu of the columns stands at its button, with the keyboard too', { skip, timeout: 60000 }, async (t) => {
  const { c1 } = await open(t);
  const button = `document.querySelector('#view [aria-label="Columns"]')`;
  await until('the button', () => c1(`!!${button}`), Boolean);
  await c1(`${button}.focus()`);
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await c1.send('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: '\r' });
  await c1.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  await until('the menu', () => c1(`document.getElementById('menu').hidden`), (is) => is === false); // prettier-ignore
  const [menu, from] = await c1(
    `[document.getElementById('menu'), ${button}].map((e) => e.getBoundingClientRect()).map(({ left, right, top, bottom }) => ({ left, right, top, bottom }))`,
  );
  assert.ok(menu.left < from.right && menu.right > from.left, `beside it: ${JSON.stringify([menu, from])}`);
  assert.ok(menu.top >= from.bottom, `over it: ${JSON.stringify([menu, from])}`);

  // A press on the button of an open menu closes it, and the next one opens it again.
  const [x, y] = [(from.left + from.right) / 2, (from.top + from.bottom) / 2];
  for (const isHidden of [true, false, true]) {
    for (const type of ['mousePressed', 'mouseReleased'])
      await c1.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    assert.equal(await c1(`document.getElementById('menu').hidden`), isHidden);
  }
});
