// The readable code of a script beside its original on the C1 page: opened from the map that `c1 deobfuscate` writes,
// and brought to the same place from both sides. In our own browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { deobfuscate } from '../src/deobfuscate.js';
import { sourceMapOf } from '../src/synced-source.js';
import { serve, skip, start, until } from './c1-page.js';

const CODE = 'function wide(a){var b=screen.width,c=a+1;return b?c:b}\nwide(3);wide(4);';
const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/a.js"></script>'],
  '/a.js': ['text/javascript', CODE],
};
const drop = (name, text) => `(() => {
  const data = new DataTransfer();
  data.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}));
  dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
})()`;
const chosen = (side) =>
  `[...document.querySelectorAll('.code-both ${side} .line[aria-selected=true] .text')].map((l) => l.textContent.trim())[0]`;
const LEFT = '> .code-scroll';
const RIGHT = '.readable';
const find = (text) =>
  `(() => { const f = document.querySelector('.code-find'); f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event('input')); })()`;
const pressLine = (side, words) => `(() => {
  const line = [...document.querySelectorAll('.code-both ${side} .line .text')].find((l) => l.textContent.includes(${JSON.stringify(words)}));
  line.scrollIntoView();
  const { left, top, height } = line.getBoundingClientRect();
  line.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: left + 20, clientY: top + height / 2 }));
})()`;

test('both sides of a script are at the same place', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Code');
  await until('the code', () => c1(`document.querySelector('.code-pane .lines')?.textContent`), (s) => /wide/.test(s ?? '')); // prettier-ignore
  const { places } = await deobfuscate(CODE, { places: true });
  await c1(drop('a.js.map', JSON.stringify(sourceMapOf(places, { file: 'readable.js', source: 'a.js' }))));
  const right = `document.querySelector('.code-both .readable:not([hidden]) .lines')?.textContent`;
  await until('the readable code', () => c1(right), (s) => /return b \? c : b;/.test(s ?? '')); // prettier-ignore

  await c1(find('wide(4)'));
  assert.equal(await until('the second call', () => c1(chosen(RIGHT)), (s) => s === 'wide(4);'), 'wide(4);'); // prettier-ignore
  await c1(pressLine(RIGHT, 'return b'));
  const at = `document.querySelector('.code-both ${LEFT} .here')?.textContent`;
  await until('the original of the return', () => c1(at), (s) => /^(return|b)$/.test(s ?? '')); // prettier-ignore
  assert.match(await c1(chosen(LEFT)), /return b\?c:b|return b \? c : b/);

  await c1(drop('b.js.map', '{"version":3}'));
  const said = `document.querySelector('.empty')?.textContent`;
  assert.match(await until('the reason', () => c1(said), Boolean), /not made by c1 deobfuscate/);
  // It stays while a site goes on, and ends with the next step of the person.
  const pages = `document.querySelector('#site').options.length`;
  const before = await c1(pages);
  await browser.open(`${home}/?later`);
  await until('the new page in the list', () => c1(pages), (n) => n > before); // prettier-ignore
  assert.match((await c1(said)) ?? '', /not made by c1 deobfuscate/);
  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Scripts').click()`);
  await until('the scripts', () => c1(`!document.querySelector('#view .empty') && !!document.querySelector('.row[data-url$="a.js"]')`), Boolean); // prettier-ignore
});
