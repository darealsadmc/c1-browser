// The sources beside the view: a press on a host leaves what belongs to it, beside whatever else the filter says.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';

test('a press on a host filters by it, and the typed text stays', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}js/a.js`, 'function ask(){ fetch("https://ads.example/1") }\nfunction other(){}');
  for (const n of [1, 2, 3]) site.request(at(1), `https://ads.example/in/${n}`, { answer: 'x' });
  site.request(at(1), 'https://sub.ads.example/4', { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Network`);
  const rowsIn = (box) => () => c1(`[...document.querySelectorAll('${box} .row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`); // prettier-ignore
  const [rows, list] = [rowsIn('#view'), rowsIn('#nav')];
  const row = (text) => `[...document.querySelectorAll('#nav .row')].find((r) => r.innerText.trim().startsWith('${text}'))`; // prettier-ignore
  const press = (text, inside = '') => c1(`${row(text)}${inside && `.querySelector('${inside}')`}.click()`);
  const type = (id, text) => c1(`(() => { const f = document.querySelector('${id}'); f.value = '${text}'; f.dispatchEvent(new Event('input')); })()`); // prettier-ignore
  const key = (name) => c1(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true }))`); // prettier-ignore

  const all = await until('the list', list, (r) => r.some((s) => /^a\.js/.test(s)));
  assert.deepEqual(all.slice(0, 5), ['Hosts 3', 'ads.example 3', 'shop.example 1', 'sub.ads.example 1', 'Scripts 1']);
  assert.match(all[5], /^a\.js shop\.example \d+$/);

  await type('#find', 'in/');
  await until('what was typed', rows, (r) => r.length === 3);
  await press('sub.ads.example');
  assert.equal((await rows()).length, 0, 'both at once');
  await press('ads.example');
  await until('the other host', rows, (r) => r.length === 3);
  assert.equal(await c1(`document.getElementById('find').value`), 'in/');
  assert.equal(await c1(`document.querySelectorAll('#nav .row[aria-selected]').length`), 1);
  assert.deepEqual((await list()).slice(0, 4), all.slice(0, 4), 'the list stays as it was');
  await type('#find', '');
  assert.equal((await rows()).length, 3);

  // While the list is closed, what it filters by stands above the view.
  await key('b');
  assert.match(await c1(`document.getElementById('sources').innerText`), /host-is:"ads\.example"/);
  assert.equal(await c1(`document.getElementById('side').offsetWidth === document.getElementById('tabs').offsetWidth + 1`), true); // prettier-ignore
  await key('b');
  await press('ads.example');
  assert.equal((await rows()).length, 5, 'the second press shows all again');

  // The triangle opens without filtering.
  await press('ads.example', '.turn');
  assert.ok((await list()).some((s) => /^in\/ 3$/.test(s)));
  assert.equal((await rows()).length, 5);
  await type('#nav input', 'ask');
  const found = await until('only what fits', list, (r) => r.some((s) => /^ask/.test(s)));
  assert.deepEqual(found.map((s) => s.split(' ')[0]), ['Scripts', 'a.js', 'ask']); // prettier-ignore
  await press('ask');
  await until('its code', () => c1('location.hash'), (h) => h === '#Code'); // prettier-ignore
  await type('#nav input', '');
  await press('ads.example');
  assert.equal(await c1('location.hash'), '#Network', 'code has no filter');
  await until('that host', rows, (r) => r.length === 3);

  // Up and down go through the table and not through the list beside it, also when nothing is chosen yet.
  await key('j');
  await until('a chosen request', () => c1(`document.querySelectorAll('#view .row[aria-selected]').length`), (n) => n === 1); // prettier-ignore

  // Folded, the sources have the whole height beside the icons.
  await key('m');
  const [icons, sources] = await c1(`['tabs', 'nav'].map((id) => { const { left, top, width, height } = document.getElementById(id).getBoundingClientRect(); return { left, top, width, height }; })`); // prettier-ignore
  assert.deepEqual([icons.width, sources.left, sources.top, sources.height], [40, 40, 0, icons.height]);
});
