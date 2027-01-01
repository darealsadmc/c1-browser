// A click marks nothing, wherever somebody scrolls after it, and a paused view still does what the person asks for.
// With a real mouse, on a site that never rests.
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
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const middleOf = (find) => `(() => {
  const node = ${find};
  if (!node) return null;
  const { left, top, width, height } = node.getBoundingClientRect();
  return width ? [Math.round(left + Math.min(width / 2, 200)), Math.round(top + height / 2)] : null;
})()`;
async function click(page, find) {
  const [x, y] = await until(find, () => page(middleOf(find)), Array.isArray);
  for (const type of ['mousePressed', 'mouseReleased'])
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
  return [x, y];
}
const wheel = (page, [x, y], deltaY) =>
  page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
const tab = (name) => `[...document.querySelectorAll('#tabs button')].find((b) => b.textContent.startsWith('${name}'))`;
const rowAt = (n) => `[...document.querySelectorAll('#view .rows .row, #view .lines > *')].filter((r) => {
  const { top } = r.getBoundingClientRect();
  return top > 250 && top < innerHeight - 100 && r.contains(document.elementFromPoint(400, top + 9));
})[${n}]`;
const scrolled = "Math.max(0, ...[...document.querySelectorAll('#view, #view *')].map((e) => e.scrollTop))";

async function opened(t, view) {
  const home = await serve(t, SITE);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  await browser.open(`${home}/`);
  const c1 = await browser.open(`chrome://c1/#${view === 'Code' ? 'Scripts' : view}`);
  if (view === 'Code') {
    await click(c1, 'document.querySelector(\'.row[data-url$="long.js"]\')');
    await click(c1, tab('Code'));
  }
  await until('many rows', () => c1("document.querySelectorAll('#view .rows .row, #view .lines > *').length"), (n) => n > 15); // prettier-ignore
  return c1;
}

for (const view of ['Network', 'Trace', 'Code'])
  test(`${view}: a click and a long way down mark nothing`, { skip, timeout: 60000 }, async (t) => {
    const c1 = await opened(t, view);
    const at = await click(c1, rowAt(2));
    await wait(200);
    for (const way of [900, 1500, 1500, -600]) {
      await wheel(c1, at, way);
      await wait(250);
      assert.equal(await c1('String(getSelection()).length'), 0, `after ${way}`);
    }
    assert.ok((await c1(scrolled)) > 1000, 'it did scroll');
  });

// The number of the row at a height, and how many rows are marked, as they would be copied.
const numberAt = (y) => `(() => {
  const box = document.elementFromPoint(400, ${y}).closest('#view .rows, #view .lines');
  return Math.floor((${y} - box.getBoundingClientRect().top) / (box.matches('.lines') ? 18 : 24));
})()`;
const copiedLines = `(() => {
  const data = new DataTransfer();
  dispatchEvent(new ClipboardEvent('copy', { clipboardData: data }));
  return data.getData('text/plain').split('\\n').length;
})()`;
for (const view of ['Network', 'Trace', 'Code'])
  test(`${view}: Shift and a click mark from the last click on`, { skip, timeout: 60000 }, async (t) => {
    const c1 = await opened(t, view);
    const [x, y] = await click(c1, rowAt(2));
    const from = await c1(numberAt(y));
    for (const way of [1200, 1200]) {
      await wheel(c1, [x, y], way);
      await wait(400); // Requests of the site as well
    }
    const to = await c1(numberAt(y));
    assert.ok(to - from > 45, `${from} to ${to}`);
    for (const type of ['mousePressed', 'mouseReleased'])
      await c1.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
        modifiers: 8,
      });
    assert.equal(await c1(copiedLines), to - from + 1);
  });

for (const view of ['Network', 'Code'])
  test(`${view}: a click into what is marked begins the next mark`, { skip, timeout: 60000 }, async (t) => {
    const c1 = await opened(t, view);
    const [, high] = await click(c1, rowAt(0));
    const first = await c1(numberAt(high));
    await wait(400); // The details of a request open below the list
    const [, low] = await c1(middleOf(rowAt(3)));
    const shiftClick = async (x, y) => {
      for (const type of ['mousePressed', 'mouseReleased'])
        await c1.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1, modifiers: 8 }); // prettier-ignore
    };
    const [x, y] = await c1(middleOf(rowAt(1)));
    const last = await c1(numberAt(low));
    assert.ok(last - first > 1, `${first} to ${last}`);
    await shiftClick(x, low);
    assert.equal(await c1(copiedLines), last - first + 1);
    await wait(700); // Else it counts as the second of two clicks
    await click(c1, rowAt(1));
    const from = await c1(numberAt(y));
    for (const way of [900, 900]) {
      await wheel(c1, [x, y], way);
      await wait(400);
    }
    const to = await c1(numberAt(y));
    await shiftClick(x, y);
    assert.ok(to - from > 30, `${from} to ${to}`);
    assert.equal(await c1(copiedLines), to - from + 1);
  });

test('a paused view does what the person asks for, and only that', { skip, timeout: 60000 }, async (t) => {
  const c1 = await opened(t, 'Network');
  const pressed = (find) => () => c1(`${find}?.getAttribute('aria-pressed') ?? null`);
  await click(c1, "document.getElementById('pause')");
  await until('the pause', pressed("document.getElementById('pause')"), (p) => p === 'true');
  await wait(400);
  const height = () => c1("document.querySelector('#view .rows').style.height");
  const before = await height();
  await wait(6500); // Longer than any question waits until it is asked again
  assert.equal(await height(), before, 'the requests of the site are held back');

  await click(c1, rowAt(1));
  await until('the row that was chosen', () => c1("document.getElementById('detail').hidden"), (h) => h === false); // prettier-ignore
  await until('its mark', () => c1("!!document.querySelector('#view .row[aria-selected=true]')"), Boolean);
  const script = "[...document.querySelectorAll('#view .chips button')].find((b) => b.textContent.startsWith('JS'))";
  await click(c1, script);
  await until('the button of the filter', pressed(script), (p) => p === 'true');
  await until('only scripts', height, (h) => h === '24px');
  for (const name of ['Trace', 'Scripts', 'Overview', 'Network']) {
    await click(c1, tab(name));
    await until(name, () => c1('decodeURIComponent(location.hash.slice(1))'), (h) => h === name); // prettier-ignore
    await until(`${name} with something in it`, () => c1("document.getElementById('view').innerText.trim().length"), (n) => n > 20); // prettier-ignore
  }
  await click(c1, "document.querySelector('#view .chips button')"); // All
  await until('all requests again', height, (h) => parseInt(h) >= parseInt(before));
  const held = await height();
  await click(c1, "document.getElementById('pause')");
  await until('the site goes on', height, (h) => parseInt(h) > parseInt(held));
});
