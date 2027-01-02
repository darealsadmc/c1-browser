// Every field of the C1 page takes a word letter by letter, with real keys, while the page is drawn again after each
// one: in every window, on a quiet and on a busy site, wide and narrow. A field that loses the cursor fails (#380).
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { serve, skip, start, until } from './c1-page.js';

const CODE = `const look = (a) => navigator.language + screen.width + a;
let n = 0;
const go = () => { look(n); fetch('/x?n=' + n++); };
for (let k = 0; k < 6; k++) go();
if (location.search) setInterval(go, 120);`;
const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/a.js"></script>'],
  '/a.js': ['text/javascript', CODE],
};
const FIELDS = `[...document.querySelectorAll('input:not([type=checkbox]):not([type=file]), textarea')]
  .filter((e) => e.checkVisibility() && !e.disabled)`;
const WINDOWS_WITH_FIELDS = ['Code', 'Search', 'Bytes', 'Breakpoints', 'Agents']; // Not the ones around the view

for (const [site, width] of [
  ['', 1400],
  ['?busy', 1400],
  ['?busy', 460],
])
  // prettier-ignore
  test(`${site || 'a quiet site'}, ${width} pixels: a word is typed into every field`, { skip, timeout: 90_000 }, async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t, { args: [`--window-size=${width},900`] });
    await browser.open(`${home}/${site}`);
    const c1 = await browser.open('chrome://c1/#Network');
    await until('requests', () => c1("document.querySelectorAll('#view .row').length > 3"), Boolean);

    const press = async ([x, y]) => {
      for (const type of ['mousePressed', 'mouseReleased'])
        await c1.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    };
    const strike = async (key) => {
      const code = { key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
      await c1.send('Input.dispatchKeyEvent', { type: 'keyDown', text: key, ...code });
      await c1.send('Input.dispatchKeyEvent', { type: 'keyUp', ...code });
      await wait(60);
    };
    const left = { value: 37, name: 'ArrowLeft' };
    const back = async () => {
      const code = { key: left.name, code: left.name, windowsVirtualKeyCode: left.value };
      await c1.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...code });
      await c1.send('Input.dispatchKeyEvent', { type: 'keyUp', ...code });
    };

    const views = await c1("import('./rail.js').then(({ VIEWS }) => VIEWS)");
    const met = new Set();
    for (const view of views) {
      await c1(`document.activeElement?.blur();
        [...document.querySelectorAll('#tabs button')].find((b) => b.textContent === '${view}').click()`);
      await wait(350);
      const count = await c1(`${FIELDS}.length`);
      for (let k = 0; k < count; k++) {
        const { at, name, isInView, isNumber } = await c1(`(() => {
          const e = (window.field = ${FIELDS}[${k}]);
          e.scrollIntoView({ block: 'nearest' });
          const r = e.getBoundingClientRect();
          return { at: [r.left + r.width / 2, r.top + r.height / 2], name: e.getAttribute('aria-label') || e.placeholder || e.id, isInView: !!e.closest('#view'), isNumber: e.type === 'number' };
        })()`);
        if (isInView) met.add(view);
        await press(at);
        if (isNumber) {
          // It has a value already, and says nothing about its cursor.
          await c1('window.field.select()');
          for (const digit of '2048') await strike(digit);
          assert.deepEqual(await c1('[window.field.value, document.activeElement === window.field]'), ['2048', true], `${view}, ${name}`); // prettier-ignore
          await c1('window.field.blur()');
          continue;
        }
        for (const letter of 'canas') await strike(letter);
        // A letter that was forgotten goes where the cursor is put.
        await back();
        await back();
        await strike('v');
        const now = '[window.field.value, document.activeElement === window.field]';
        assert.deepEqual(await c1(now), ['canvas', true], `${view}, ${name}`);
        // Windows can also deliver a letter as text. The cursor has to stand behind it then, or the next one is lost.
        for (const letter of 'xy') {
          await c1.send('Input.insertText', { text: letter });
          await wait(60);
          assert.equal(await c1('getSelection().type'), 'Caret', `${view}, ${name}: the cursor after ${letter}`);
        }
        assert.deepEqual(await c1(now), ['canvxyas', true], `${view}, ${name}`);
        await c1(`(() => {
          window.field.value = '';
          window.field.dispatchEvent(new Event('input', { bubbles: true }));
          window.field.blur();
        })()`);
      }
    }
    assert.deepEqual(WINDOWS_WITH_FIELDS.filter((view) => !met.has(view)), [], 'windows whose fields were not found'); // prettier-ignore
  });
