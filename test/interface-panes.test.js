// The panes of the C1 page in a wide window: the navigator, the code below a table, and the way back through details.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/a.js"></script>'],
  '/a.js': [
    'text/javascript',
    'function look(){return screen.width}\nfunction ask(){return navigator.language}\nlook();ask();',
  ],
};
const key = (name) => `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true }))`;
const text = (id) => `document.getElementById('${id}').innerText`;
const row = (box, words) =>
  `[...document.querySelectorAll('${box} .row')].find((r) => [r, ...r.querySelectorAll('[title]')].some((e) => (e.innerText + ' ' + e.title).includes(${JSON.stringify(words)})))`;

test(
  'the navigator leads to code, the pane follows a row, and details go back',
  { skip, timeout: 60000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t, { args: ['--window-size=1400,900'] });
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Trace');
    await until('events', () => c1(`!!${row('#view', 'Screen.width')} && !!${row('#view', 'Navigator.language')}`), (x) => x); // prettier-ignore
    await c1(key('g'));
    await until('the script', () => c1(text('nav')), (s) => /a\.js/.test(s)); // prettier-ignore
    await c1(
      `(() => { const f = document.querySelector('#nav input'); f.value = 'look'; f.dispatchEvent(new Event('input')); })()`,
    );
    const found = await until('only what fits', () => c1(text('nav')), (s) => /look/.test(s) && !/\bask\b/.test(s)); // prettier-ignore
    assert.match(found, /127\.0\.0\.1/);
    await c1(`${row('#nav', 'look')}.click()`);
    const line = `document.querySelector('.code-pane .line[aria-selected=true]')?.textContent`;
    await until('its code', () => c1(line), (s) => /function look/.test(s)); // prettier-ignore

    await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Trace').click()`);
    await c1(`document.activeElement.blur(); ${key('c')}`);
    for (const [name, code] of [
      ['Screen.width', /screen\.width/],
      ['Navigator.language', /navigator\.language/],
    ]) {
      // prettier-ignore
      await c1(`${row('#view', name)}.click()`);
      await until(name, () => c1(`document.querySelector('#dock .line[aria-selected=true]')?.textContent`), (s) => code.test(s)); // prettier-ignore
    }
    await c1(key('['));
    await until('the details before', () => c1(text('detail')), (s) => /Screen\.width/.test(s)); // prettier-ignore
    await c1(key(']'));
    await until('and on', () => c1(text('detail')), (s) => /Navigator\.language/.test(s)); // prettier-ignore
    // Both panes are there again on the next page.
    const next = await browser.open('chrome://c1/#Trace');
    await until('the panes', () => next(`!document.getElementById('nav').hidden && !document.getElementById('dock').hidden`), (x) => x); // prettier-ignore
  },
);

test('a name that is shown shorter is copied whole, a piece of it as it is', { skip, timeout: 60000 }, async (t) => {
  const code = 'navigator.hardwareConcurrency; navigator.language;';
  const home = await serve(t, { ...SITE, '/a.js': ['text/javascript', code] });
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Trace');
  await until('events', () => c1(`!!${row('#view', 'hardwareConcurrency')}`), Boolean);
  await c1(key('g'));
  const cell = `[...document.querySelectorAll('#view .row > *')].find((c) => c.title === 'Navigator.hardwareConcurrency')`;
  const shown = await until('a shorter name', () => c1(`${cell}?.innerText`), (s) => s?.includes('…')); // prettier-ignore
  const copied = (to) =>
    c1(`(async () => {
      const text = document.createTreeWalker(${cell}, NodeFilter.SHOW_TEXT).nextNode();
      getSelection().setBaseAndExtent(text, 0, text, ${to});
      return (await import('./rows-in-sight.js')).markedText();
    })()`);
  assert.equal(await copied(shown.length), 'Navigator.hardwareConcurrency');
  assert.equal(await copied(3), 'Nav');
});
