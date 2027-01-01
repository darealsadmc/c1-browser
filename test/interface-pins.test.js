// A source is pinned or muted from its row. A muted one is out of sight everywhere, and the last line says how much.
// With the list of sources closed, both stand above the view.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';

test('a host is muted and shown again, and another one pinned', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function a(){ fetch("https://ads.example/1") }');
  for (const n of [1, 2, 3]) site.request(at(1), `https://ads.example/${n}`, { answer: 'x' });
  site.request(at(1), 'https://sub.ads.example/4', { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Network`);
  const rows = () => c1(`[...document.querySelectorAll('#view .row')].map((r) => r.innerText.replace(/\\s+/g, ' '))`);
  const said = (id) => () => c1(`document.getElementById('${id}').hidden ? '' : document.getElementById('${id}').innerText`); // prettier-ignore
  const [bar, muted] = [said('sources'), said('muted')];
  const key = (name) => c1(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true }))`); // prettier-ignore
  const menuOn = (text) => c1(`[...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${text}')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }))`); // prettier-ignore
  const press = (text) => c1(`[...document.querySelectorAll('#menu button')].find((b) => b.textContent.startsWith('${text}')).click()`); // prettier-ignore

  await until('the requests', rows, (r) => r.length === 5);
  assert.equal(await bar(), '');
  await menuOn('ads.example');
  const offered = await c1(`document.getElementById('menu').innerText`);
  assert.match(offered, /Pin host\s+(sub\.)?ads\.example/);
  await press('Mute host');
  const shorter = await until('the shorter list', rows, (r) => r.length < 5);
  assert.ok(shorter.length === 2 || shorter.length === 4, 'exactly that host');
  assert.match(await muted(), new RegExp(`1 muted, ${5 - shorter.length} events hidden`));
  assert.equal(await bar(), '');
  await key('b');
  assert.match(await bar(), /1 muted/);
  assert.equal(await muted(), '', 'in one place only');

  await c1(`document.querySelector('#sources [data-key="muted"]').click()`);
  await press('host');
  await until('all of them again', rows, (r) => r.length === 5);
  assert.equal(await bar(), '');

  await menuOn('sub.ads.example');
  await press('Pin host');
  await until('the pin', bar, (b) => /sub\.ads\.example/.test(b));
  await c1(`document.querySelector('#sources .pin button').click()`);
  await until('only that host', rows, (r) => r.length === 1);
  await c1(`document.querySelector('#sources .pin button').click()`);
  await until('everything', rows, (r) => r.length === 5);
});
