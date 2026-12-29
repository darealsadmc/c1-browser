// What somebody marks in C1 stays that text, wherever they scroll and whatever the site does, and copying gives all of
// it. With a real mouse, in every view that has a list or code.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const LINES = Array.from({ length: 600 }, (_, n) => `function f${n}(a) {\n  return a + ${n};\n}`).join('\n');
const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/long.js"></script>'],
  '/long.js': [
    'text/javascript',
    `${LINES}
for (let n = 0; n < 150; n++) fetch('/first?n=' + n);
let more = 0;
setInterval(() => { fetch('/more?n=' + more++); localStorage.setItem('k' + more, navigator.language); }, 150);`,
  ],
};
// The highest list or code in sight, with what is needed to mark in it.
const FIND = `(() => {
  const boxes = [...document.querySelectorAll('#view [data-grid], #view .lines')].filter((b) => b.offsetParent);
  const box = boxes.sort((a, b) => b.offsetHeight - a.offsetHeight)[0];
  if (!box) return null;
  let pane = box;
  while (pane && !(pane.scrollHeight > pane.clientHeight + 300 && /auto|scroll/.test(getComputedStyle(pane).overflowY))) pane = pane.parentElement;
  if (!pane) return null;
  window.pane = pane; window.box = box;
  const { top, bottom } = pane.getBoundingClientRect();
  const rows = [...box.children].filter((r) => r.getBoundingClientRect().top > top + 40 && r.getBoundingClientRect().bottom < bottom);
  // Behind the middle of a text that is long enough: a number at the right of its cell begins late.
  const spot = (row) => {
    const cells = row.querySelector('.text') ? [row.querySelector('.text')] : [...row.children];
    const cell = cells.find((c) => c.textContent.trim().length > 5);
    if (!cell) return null;
    const text = document.createRange();
    text.selectNodeContents(cell);
    const r = text.getBoundingClientRect();
    return [Math.round(r.left + r.width * 0.7), Math.round(r.top + r.height / 2)]; // Whole pixels, as a mouse has them
  };
  const good = rows.map((row, n) => [n, spot(row)]).filter(([, at]) => at);
  const [first, last] = [good[1], good.find(([n]) => n >= good[1]?.[0] + 4)];
  return last && { from: first[1], to: last[1], lines: last[0] - first[0] + 1 };
})()`;

async function mouse(page, type, [x, y], more = {}) {
  await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1, ...more });
}
async function drag(page, { from, to }) {
  await mouse(page, 'mousePressed', from);
  for (const part of [0.3, 0.6, 1])
    await mouse(page, 'mouseMoved', [from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part]);
  await mouse(page, 'mouseReleased', to);
}
const wheel = (page, [x, y], deltaY) =>
  page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
async function press(page, key, commands) {
  const code = {
    key,
    code: `Key${key.toUpperCase()}`,
    windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
    modifiers: 2,
  };
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...code, commands });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...code });
}
async function copied(page) {
  await page('window.copied = undefined');
  await press(page, 'c', ['copy']);
  return page('window.copied');
}
const listen = "addEventListener('copy', (e) => { window.copied = e.clipboardData.getData('text/plain'); })";
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

for (const view of ['Network', 'Trace', 'Code'])
  test(`${view}: marked text stays what it is`, { skip, timeout: 60000 }, async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t);
    await browser.open(`${home}/`);
    const c1 = await browser.open(`chrome://c1/#${view === 'Code' ? 'Scripts' : view}`);
    if (view === 'Code') {
      await until(
        'the script',
        () => c1('!!document.querySelector(\'.row[data-url$="long.js"]\')'),
        (x) => x,
      );
      await c1(
        "document.querySelector('.row[data-url$=\"long.js\"]').click(); [...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Code').click()",
      );
    }
    await c1(listen);
    // The Code view moves once more when its bar comes, just after the code (#353).
    let before;
    const spots = await until(
      'a long list that stands still',
      () => c1(FIND),
      (s) => {
        const was = before;
        before = JSON.stringify(s);
        return s?.lines > 4 && before === was;
      },
    );
    await drag(c1, spots);
    const first = await copied(c1);
    assert.equal(first?.split('\n').length, spots.lines, first);
    const top = await c1('pane.scrollTop');
    for (const way of [900, 5000, -300]) {
      await wheel(c1, spots.to, way);
      await wait(250);
      assert.equal(await copied(c1), first, `after ${way}`);
    }
    assert.notEqual(await c1('pane.scrollTop'), top, 'it did scroll');
    await c1(`pane.scrollTop = ${top}`);
    await wait(1200); // Several requests of the site
    assert.equal(await copied(c1), first, 'back again');

    // The list goes on when the mark is taken away, and Ctrl+A is the whole list.
    await mouse(c1, 'mousePressed', spots.from);
    await mouse(c1, 'mouseReleased', spots.from);
    await press(c1, 'a', ['selectAll']);
    const all = (await copied(c1)).split('\n');
    const height = await c1('box.offsetHeight');
    assert.equal(all.length, Math.round(height / (view === 'Code' ? 18 : 24)));
  });
