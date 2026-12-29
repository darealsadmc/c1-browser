// A person marks a request and a script from their rows. The mark is on the row, in the details and in the filter, and
// it is there again when the page is opened anew.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';

test('a request and a script are marked, found by the mark and cleared again', { skip, timeout: 90000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function a(){ fetch("/event") }');
  for (const n of [1, 2, 3]) site.request(at(1), `${HOME}event?n=${n}`, { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  let c1 = await browser.open(`${server.url}#Network`);
  const rows = () => c1(`[...document.querySelectorAll('#view .row')].map((r) => [r.innerText.replace(/\\s+/g, ' '), r.dataset.mark])`); // prettier-ignore
  const marked = async () => (await rows()).filter(([, mark]) => mark);
  const menuOn = (text) => c1(`[...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${text}')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }))`); // prettier-ignore
  const form = () => until('the form', () => c1(`!!document.querySelector('#menu:not([hidden]) .mark-form')`), Boolean);
  const press = (what) => c1(`document.querySelector('#menu ${what}').click()`);
  const filter = (text) => c1(`(() => { const f = document.getElementById('find'); f.value = '${text}'; f.dispatchEvent(new Event('input')); })()`); // prettier-ignore

  await until('the requests', rows, (r) => r.length === 4);
  await menuOn('n=2');
  await form();
  await c1(`document.querySelector('.mark-form .name').value = 'the odd one'`);
  await press('[data-mark="red"]');
  const [[text, color], ...others] = await until('the marked row', marked, (r) => r.length > 0);
  assert.match(text, /n=2.*the odd one/);
  assert.deepEqual([color, others], ['red', []]);

  await filter('mark:odd');
  await until('only the marked one', rows, (r) => r.length === 1);
  await filter('-mark:*');
  await until('all the others', rows, (r) => r.length === 3);
  await filter('');

  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent.startsWith('Scripts')).click()`);
  await until('the script', rows, (r) => r.some(([s]) => /a\.js/.test(s)));
  await menuOn('a.js');
  await form();
  await c1(`document.querySelector('.mark-form .name').value = 'sends events'`);
  await c1(`document.querySelector('.mark-form').requestSubmit()`);
  await until('the marked script', marked, (r) => r.length === 1 && /sends events/.test(r[0][0]) && r[0][1] === 'text');

  c1 = await browser.open(`${server.url}#Network`);
  await until('the mark in a new page', marked, (r) => r.length === 1 && /n=2/.test(r[0][0]));
  await c1(`document.querySelector('#view .row[data-mark="red"]').click()`);
  const lines = () => c1(`document.querySelector('#detail .mark-lines')?.innerText ?? ''`);
  assert.match(await until('the line in the details', lines, Boolean), /the odd one\s+C1 page \(a person\)/);
  await menuOn('n=2');
  await form();
  await c1(`[...document.querySelectorAll('#menu button')].find((b) => b.textContent === 'Remove mark').click()`);
  await until('no mark', marked, (r) => r.length === 0);
  assert.equal(await lines(), '');
});
