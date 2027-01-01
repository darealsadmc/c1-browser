// The lines around a table and the row that is chosen: how high they are, and what the last line says.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { fullVisit } from './full-visit.js';
import { openRecording, the } from './hands.js';

const height = (selector) => `${the(selector)}.getBoundingClientRect().height`;
const place = (c1) => () => c1("document.getElementById('place').innerText");
// Every colour that text of the chosen row has, beside the one of the row.
const COLOURS = `(() => {
  const row = document.querySelector('#view .row[aria-selected="true"]');
  const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const all = new Set([getComputedStyle(row).color]);
  for (let n; (n = walk.nextNode()); ) all.add(getComputedStyle(n.parentElement).color);
  return [...all];
})()`;

test('the lines around a table and its chosen row', { skip, timeout: 90_000 }, async (t) => {
  const { c1, click, key } = await openRecording(t, fullVisit().bytes, 'Network', { size: [1400, 900] });
  await until('the requests', place(c1), (s) => s === '121 rows');
  for (const [selector, pixels] of [['.toolbar', 30], ['.head', 24], ['.row', 24], ['body > footer', 24], ['body > header', 60]])
    assert.equal(await c1(height(selector)), pixels, selector); // prettier-ignore

  for (const [view, rows] of [['Network', 121], ['Trace', 602]]) {
    await click(the('#tabs button', view));
    await until(`the rows of ${view}`, place(c1), (s) => s.includes(`${rows}`));
    await click(the('#view .row:nth-child(4) > :nth-child(3)'));
    await until('its place', place(c1), (s) => s === `row 4 of ${rows}`);
    assert.equal((await c1(COLOURS)).length, 1, 'one colour for all text of the chosen row');
    await key('j');
    await until('the next one', place(c1), (s) => s === `row 5 of ${rows}`);
    await key('Escape');
    await until('nothing chosen', place(c1), (s) => s === `${rows} rows`);
  } // prettier-ignore
  await click(the('#tabs button', 'Overview'));
  await until('no table of its own', place(c1), (s) => s === '');
});

const rows = (c1) => () => c1("document.querySelectorAll('#view .row').length");
// An edge that is dragged stays under the pointer: the sizes begin at the last line, however high that is.
test('the edges below the list follow the pointer', { skip, timeout: 60_000 }, async (t) => {
  const { c1, click, key } = await openRecording(t, fullVisit().bytes, 'Network', { size: [1400, 900] });
  await until('the requests', rows(c1), (n) => n > 10);
  const mouse = (type, y) => c1.send('Input.dispatchMouseEvent', { type, x: 700, y, button: 'left', buttons: 1, clickCount: 1 }); // prettier-ignore
  const follows = async (pane) => {
    const top = () => c1(`document.getElementById('${pane}').getBoundingClientRect().top`);
    const from = Math.round(await until(pane, top, (y) => y > 100));
    await mouse('mousePressed', from);
    for (const y of [from - 20, from - 90]) await mouse('mouseMoved', y);
    await mouse('mouseReleased', from - 90);
    assert.ok(Math.abs((await top()) - (from - 90)) <= 1, `${pane} at ${from - 90}, not ${await top()}`);
  };
  await key('c');
  await follows('dock');
  await key('c');
  await click(the('#view .row:nth-child(4)'));
  await follows('detail');
});

test('a request that is closed leaves no row chosen', { skip, timeout: 60_000 }, async (t) => {
  const { c1, click, key } = await openRecording(t, fullVisit().bytes, 'Network', { size: [1400, 900] });
  await until('the requests', rows(c1), (n) => n > 10);
  const chosen = () => c1("document.querySelectorAll('#view .row[aria-selected=true]').length");
  for (const close of [() => key('Escape'), () => click(the('.request-head .close'))]) {
    await click(the('#view .row:nth-child(4)'));
    await until('the chosen row', chosen, (n) => n === 1);
    await close();
    await until('none', chosen, (n) => n === 0, 4);
  }
});
