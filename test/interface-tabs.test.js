// Several places of one recording in tabs: a row opened with Ctrl stands in a new one, and the old one stays as it was.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';

test('a tab keeps its view, filter and what is open', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function a(){ fetch("/event") }');
  for (const n of [1, 2, 3]) site.request(at(1), `https://api.example/${n}`, { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Network`);
  const rows = () => c1(`document.querySelectorAll('#view .row').length`);
  const names = () => c1(`[...document.querySelectorAll('#opened .pin button:first-child')].map((b) => (b.ariaCurrent ? '> ' : '') + b.innerText.replace(/\\s+/g, ' '))`); // prettier-ignore
  const detail = () => c1(`document.getElementById('detail').hidden`);
  const key = (k) => c1(`dispatchEvent(new KeyboardEvent('keydown', { key: '${k}' }))`);
  const press = (k) => c1(`document.querySelectorAll('#opened .pin button:first-child')[${k}].click()`);

  await until('the requests', rows, (n) => n === 4);
  assert.deepEqual(await names(), []);
  await c1(`(() => { const f = document.getElementById('find'); f.value = 'host:api.example'; f.dispatchEvent(new Event('input')); })()`); // prettier-ignore
  await until('the filtered ones', rows, (n) => n === 3);

  await c1(`document.querySelectorAll('#view .row')[1].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`); // prettier-ignore
  const opened = await until('two tabs', names, (n) => n.length === 2);
  assert.match(opened[0], /^Network host:api\.example$/);
  assert.match(opened[1], /^> Network .*api\.example\/2|^> Network .*\b2\b/);
  assert.equal(await detail(), false);

  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Scripts').click()`);
  await press(0);
  await until('the first tab', names, (n) => n[0].startsWith('> '));
  assert.deepEqual([await rows(), await detail()], [3, true]);
  assert.match((await names())[1], /^Scripts/);

  await press(1);
  await until('the second tab', names, (n) => n[1].startsWith('> Scripts'));
  await key('x');
  await until('one tab', names, (n) => n.length === 0);
  assert.equal(await until('its requests', rows, (n) => n === 3), 3);
});
