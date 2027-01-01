// The lines around a table and the row that is chosen: how high they are, and what the last line says.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { fullVisit } from './full-visit.js';
import { openRecording, the } from './hands.js';
import { HOME, Site } from './shop.js';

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

  // With the sources beside them, the page and the filter stand in one line only where both have room.
  for (const [width, lines] of [[1400, 1], [1200, 1], [1000, 2], [900, 2]]) {
    await c1.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    const [site, find, room] = await c1(`['site', 'find'].map((id) => document.getElementById(id).getBoundingClientRect()).flatMap((r, n) => (n ? [r.top, r.width] : [r.top]))`);
    assert.deepEqual([find === site ? 1 : 2, room > 200], [lines, true], `${width} wide: a field of ${room} pixels`);
  } // prettier-ignore
});

const rows = (c1) => () => c1("document.querySelectorAll('#view .row').length");
// The first and the last row that are whole in sight, with the middle of each.
const ENDS = `(() => {
  const view = document.getElementById('view').getBoundingClientRect();
  const head = document.querySelector('#view .head').getBoundingClientRect().bottom;
  const all = [...document.querySelectorAll('#view .row')].map((row) => row.getBoundingClientRect());
  const whole = all.filter((r) => r.top >= head && r.bottom <= view.bottom).sort((a, b) => a.top - b.top);
  return [whole[0], whole.at(-1)].map((r) => Math.round(r.top + r.height / 2));
})()`;
test('a press on a row that is in sight does not move the list', { skip, timeout: 60_000 }, async (t) => {
  const { c1 } = await openRecording(t, fullVisit().bytes, 'Trace', { size: [1400, 900] });
  await until('the events', rows(c1), (n) => n > 20);
  const top = () => c1("document.getElementById('view').scrollTop");
  await c1("document.getElementById('view').scrollTop = 24 * 40 + 7");
  await new Promise((ok) => setTimeout(ok, 300));
  const before = await top();
  for (const which of [0, 1]) {
    const y = (await c1(ENDS))[which];
    for (const type of ['mousePressed', 'mouseReleased'])
      await c1.send('Input.dispatchMouseEvent', { type, x: 500, y, button: 'left', clickCount: 1 });
    await until('its details', () => c1("!document.getElementById('detail').hidden"), Boolean);
    await new Promise((ok) => setTimeout(ok, 400));
    assert.equal(await top(), before, which ? 'the last row' : 'the first row');
  }
});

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

const LONG = `https://h000.example/a/${'deep/'.repeat(60)}end?token=${'x1'.repeat(900)}`;
const box = (c1, selector) => c1(`(({ left, right, top, bottom, width, height }) => ({ left, right, top, bottom, width, height }))(${the(selector)}.getBoundingClientRect())`); // prettier-ignore
// An empty upload, a full one, and an address that is longer than its room.
function requests() {
  const site = new Site();
  const at = site.script(`${HOME}a.js`, 'function a(){}');
  const got = 'content-type: application/json\n';
  site.request(at(1), 'https://h000.example/empty', { answer: '{"a":1}', got });
  site.request(at(1), 'https://h000.example/full', { method: 'POST', body: '{"b":2}', answer: '{"c":3}', got });
  site.request(at(1), LONG, { answer: '{"d":4}', got });
  return site.end();
}
const WORDS = ['/empty', '/full', 'end?'];
const open = async (c1, click, word) => {
  await click(the(`#view .row:nth-child(${1 + WORDS.indexOf(word)})`));
  await until(word, () => c1(`${the('.request-head .address')}.textContent`), (s) => s.includes(word)); // prettier-ignore
  await until(
    'its answer',
    () => c1(`${the('.got .lines')}?.innerText`),
    (s) => /\d/.test(s),
  );
};

test('an open request: labels, the whole address, the form, and the shares', { skip, timeout: 90_000 }, async (t) => {
  const { c1, click } = await openRecording(t, requests(), 'Network', { size: [1400, 900] });
  await until('the requests', rows(c1), (n) => n === 3);
  await open(c1, click, '/full');
  const [method, status] = [await box(c1, '.labels > :first-child'), await box(c1, '.labels > :last-child')];
  assert.ok(method.height === 18 && status.height === 18 && status.top === method.bottom + 4, 'one below the other');
  assert.ok(method.width >= 72 && method.width === status.width);
  const even = [await box(c1, '.sent'), await box(c1, '.got')];
  assert.ok(Math.abs(even[0].width - even[1].width) < 12, 'both with something in them are as wide');

  // The form stands in the line of the tabs, and only while a body is in sight.
  const [line, form] = [await box(c1, '.got .tabs'), await box(c1, '.got .forms select')];
  assert.ok(line.height === 30 && form.top >= line.top && form.bottom <= line.bottom);
  await click(the('.got [role=tab]', 'Headers'));
  assert.equal(await c1(`!!${the('.got .forms select')}`), false);
  await click(the('.got [role=tab]', 'Body'));
  assert.equal(await c1(`!!${the('.got .forms select')}`), true);

  // An empty half leaves its room to the other, until somebody wants it otherwise.
  await open(c1, click, '/empty');
  const sent = await box(c1, '.sent');
  assert.ok(sent.width < 0.45 * (await box(c1, '.got')).width, `${sent.width} px for nothing`);
  const mouse = (type, x) => c1.send('Input.dispatchMouseEvent', { type, x, y: sent.bottom - 60, button: 'left', buttons: 1, clickCount: 1 }); // prettier-ignore
  await mouse('mousePressed', Math.round(sent.right));
  for (const x of [500, 600]) await mouse('mouseMoved', x);
  await mouse('mouseReleased', 600);
  assert.ok(Math.abs((await box(c1, '.sent')).right - 600) <= 3, 'the edge is at the pointer');
  await open(c1, click, '/full');
  assert.ok(Math.abs((await box(c1, '.sent')).width - even[0].width) <= 1, 'the other width is as it was');

  await open(c1, click, 'end?');
  assert.equal(await c1(`${the('.address')}.textContent`), LONG);
  const long = await box(c1, '.address');
  assert.ok(long.height <= 64 && (await c1(`(({ scrollHeight, clientHeight, scrollWidth, clientWidth }) => scrollHeight > clientHeight && scrollWidth <= clientWidth)(${the('.address')})`)), 'four lines, and the rest by scrolling'); // prettier-ignore
});

test('an open request in a side panel is as wide as the panel', { skip, timeout: 60_000 }, async (t) => {
  const { c1, click } = await openRecording(t, requests(), 'Network', { size: [500, 900] });
  await c1.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
  await until('the requests', rows(c1), (n) => n === 3);
  for (const word of ['/full', '/empty', 'end?']) {
    await open(c1, click, word);
    const over = await c1(`[...document.querySelectorAll('#detail *')].filter((e) => e.checkVisibility() && !e.closest('.code-scroll, [role=tablist], .body-facts') && e.getBoundingClientRect().right > document.getElementById('detail').getBoundingClientRect().right + 1).map((e) => e.className || e.tagName)`); // prettier-ignore
    assert.deepEqual(over, [], word);
    await click(the('.request-head .back'));
  }
});
