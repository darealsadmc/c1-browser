// Packed code on the C1 page: laid out, searched, folded, marked where it did something, and followed from call to
// function and back. In our own browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const CODE =
  'function wide(){return screen.width}function idle(a){if(a){return a+1}return"never"}' +
  'function gather(){const all=[wide(),wide()];return all}gather();';
const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/packed.js"></script>'],
  '/packed.js': ['text/javascript', CODE],
};
const press = (text) =>
  `[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(${JSON.stringify(text)})).click()`;
const lines = `[...document.querySelectorAll('.code-pane .line')].map((l) => [l.querySelector('.place').textContent,
  l.querySelector('.text').textContent, [...l.querySelectorAll(':scope > .note')].map((n) => n.textContent)])`;
const chosen = `document.querySelector('.code-pane .line[aria-selected=true] .text')?.textContent.trim()`;
const at = (words, n = 0) => {
  let from = -1;
  for (let k = 0; k <= n; k++) from = CODE.indexOf(words, from + 1);
  return `1:${from + 1}`;
};

async function open(t) {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Code');
  const marked = (l) => l?.some?.(([, , notes]) => notes.some((n) => /Screen\.width/.test(n)));
  assert.equal((await until('marked code', () => c1(lines), marked)).length, 1, 'short lines stay as they are');
  await c1(press('Pretty'));
  return { c1, all: await until('its lines', () => c1(lines), (l) => l.length > 9 && marked(l)) }; // prettier-ignore
}

test(
  'packed code is laid out with its places and marked where it did something',
  { skip, timeout: 60000 },
  async (t) => {
    const { c1, all } = await open(t);
    const line = (text) => all.find(([, code]) => code.trim().startsWith(text));
    assert.equal(line('return screen.width')[0], at('return screen'));
    assert.match(line('return screen.width')[2][0], /^Screen\.width \d+ ×≥2$/);
    assert.equal(line('const all')[0], at('const all'));
    assert.ok(line('function wide')[2].some((n) => n === '← 2 call sites'));
    assert.deepEqual(line('gather();')[2], ['→ gather']);

    // Closing what did nothing leaves the rest.
    await c1(press('Recorded only'));
    const less = await until('idle to close', () => c1(lines), (l) => l.length < all.length); // prettier-ignore
    assert.ok(!less.some(([, code]) => /never/.test(code)) && less.some(([, code]) => /screen\.width/.test(code)));
  },
);

test('search, a call to its function, and the way back', { skip, timeout: 60000 }, async (t) => {
  const { c1 } = await open(t);
  const find = (text) =>
    c1(`(() => { const f = document.querySelector('.code-find'); f.value = ${JSON.stringify(text)};
      f.dispatchEvent(new Event('input')); })()`);
  await find('/ret\\w+/');
  assert.match(await until('hits', () => c1(`document.querySelector('.code-bar').textContent`), (s) => /1\/4/.test(s)), /1\/4/); // prettier-ignore
  await find(at('gather()', 1));
  await until('the place', () => c1(chosen), (s) => s === 'gather();'); // prettier-ignore
  await c1(press('→ gather'));
  await until('the function', () => c1(chosen), (s) => /^function gather/.test(s)); // prettier-ignore
  await c1(`document.querySelector('.code-bar [title^=Back]').click()`);
  await until('the call again', () => c1(chosen), (s) => s === 'gather();'); // prettier-ignore
  // A mark leads to the event, and the event shows the same code.
  await c1(press('Screen.width'));
  const small = `[...document.querySelectorAll('#detail .code-small .line')].map((l) => l.textContent).join('|')`;
  assert.match(
    await until(
      'its code',
      () => c1(small),
      (s) => /screen\.width/.test(s),
    ),
    /function wide/,
  );
});

// In a narrow window the bar above the code takes several lines.
test('the first line of the code stays where it was drawn', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Scripts');
  await c1.send('Emulation.setDeviceMetricsOverride', { width: 784, height: 700, deviceScaleFactor: 1, mobile: false });
  const row = `document.querySelector('.row[data-url$="packed.js"]')`;
  await until('the script', () => c1(`!!${row}`), Boolean);
  await c1(`window.seen = [];
    (function look() {
      const line = document.querySelector('.code-pane .line');
      const top = line?.checkVisibility() && Math.round(line.getBoundingClientRect().top);
      if (top && seen.at(-1) !== top) seen.push(top);
      requestAnimationFrame(look);
    })();
    ${row}.click();
    [...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Code').click();`);
  await until('the whole bar', () => c1(`document.querySelectorAll('.code-bar button').length`), (n) => n > 4); // prettier-ignore
  await new Promise((ok) => setTimeout(ok, 500));
  assert.equal((await c1('seen')).length, 1, JSON.stringify(await c1('seen')));
});
