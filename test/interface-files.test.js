// The files of a page beside the views, and the open scripts as tabs above the code.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';
const A = 'function a(){ fetch("/api/v1/event") }';

test('files stand by host and folder, and scripts stay open as tabs', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  for (const name of ['a', 'b']) site.request(null, `${HOME}static/${name}.js`, { answer: 'x' });
  const at = site.script(`${HOME}static/a.js`, A);
  site.script(`${HOME}static/b.js`, 'function b(){ return 2 }')(1);
  for (const n of [1, 2]) site.request(at(1), `${HOME}api/v1/event?n=${n}`, { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Network`);
  const rows = () => c1(`[...document.querySelectorAll('#nav .row')].map((r) => r.querySelector('.node')?.innerText.replace(/\\s+/g, ' ').trim())`); // prettier-ignore
  const press = (text) => c1(`[...document.querySelectorAll('#nav .row')].find((r) => r.innerText.trim().startsWith('${text}')).click()`); // prettier-ignore
  const tabs = () => c1(`document.querySelector('.code-files')?.hidden !== false ? [] : [...document.querySelectorAll('.code-files .pin button:first-child')].map((b) => (b.ariaCurrent ? '> ' : '') + b.innerText)`); // prettier-ignore

  await until('the requests', () => c1(`document.querySelectorAll('#view .row').length`), (n) => n === 5); // prettier-ignore
  await c1(`document.getElementById('naved').getAttribute('aria-pressed') === 'true' || document.getElementById('naved').click()`); // prettier-ignore
  await until(
    'the chips',
    () => c1(`document.querySelectorAll('#nav .chips button').length`),
    (n) => n === 2,
  );
  await c1(`document.querySelectorAll('#nav .chips button')[1].click()`);
  await until('the folders', rows, (r) => r.length === 4);
  assert.deepEqual(await rows(), ['shop.example 4', 'api/v1/ 1', 'static/ 2', '/']);

  await press('api/v1/');
  await until('the file in it', rows, (r) => r.includes('event ×2'));
  await press('event');
  const detail = () => c1(`document.getElementById('detail').hidden ? '' : document.getElementById('detail').innerText`); // prettier-ignore
  assert.match(await until('the last request', detail, Boolean), /event\?n=2/);

  await press('static/');
  await until('the scripts', rows, (r) => r.includes('a.js'));
  await press('a.js');
  const facts = () => c1(`document.querySelector('.code-bar .facts')?.title ?? ''`);
  const digest = createHash('sha256').update(A).digest('hex');
  assert.match(await until('its digest', facts, (s) => /SHA-256 \w/.test(s)), new RegExp(digest));
  assert.deepEqual(await tabs(), [], 'one script needs no tabs');
  await press('b.js');
  assert.deepEqual(await until('both scripts', tabs, (n) => n.length === 2), ['a.js', '> b.js']);
  await c1(`document.querySelectorAll('.code-files .off')[1].click()`);
  await until('one again', tabs, (n) => n.length === 0);
  assert.match(await until('the other script', () => c1(`document.querySelector('#view .lines').innerText`), (s) => /function a/.test(s)), /event/); // prettier-ignore
});
