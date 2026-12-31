// The filter as rows writes the filter field and follows it, and a field of the requests becomes a column.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';
const rowsOf = `[...document.querySelectorAll('#view [data-grid="network"] .row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`;
const change = (selector, value, event) => `(() => {
  const node = document.querySelector(${JSON.stringify(selector)});
  node.value = ${JSON.stringify(value)};
  node.dispatchEvent(new Event('${event}', { bubbles: true }));
})()`;

async function open(t, more = []) {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function a(){}');
  for (const type of ['start', 'move', 'end']) site.request(at(1), `${HOME}event`, { method: 'POST', body: JSON.stringify({ event: { type } }) }); // prettier-ignore
  for (const url of ['https://b.example/2', ...more]) site.request(at(1), url, { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Network`);
  await until('the requests', () => c1(rowsOf), (r) => r.length === 5 + more.length); // prettier-ignore
  return c1;
}

test('rows and the filter field are one filter, and a row can be off', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t);
  const field = () => c1(`document.getElementById('find').value`);
  const listed = (n) => until(`${n} requests`, () => c1(rowsOf), (r) => r.length === n); // prettier-ignore
  await c1(change('#find', 'host:shop.example', 'input'));
  await listed(4);
  await c1(change('#find', 'sent:$.event.type=move', 'input'));
  await listed(1);
  await c1(change('#find', 'host:shop.example', 'input'));
  await listed(4);
  await c1(`document.getElementById('rowed').click()`);
  assert.equal(await c1(`document.querySelector('.filter-row .value').value`), 'shop.example');

  await c1(change('.filter-row .how', '-has', 'change'));
  await listed(1);
  assert.equal(await field(), '-host:shop.example');
  await c1(`document.querySelector('.filter-row input').click()`);
  await listed(5);
  assert.equal(await field(), '');
  // The field is written in: the row that is off stays, and the new word is a row too.
  await c1(change('#find', 'method:POST', 'input'));
  await listed(3);
  assert.deepEqual(await c1(`[...document.querySelectorAll('.filter-row .value')].map((i) => i.value)`), ['shop.example', 'POST']); // prettier-ignore

  await c1(`document.querySelector('.filter-foot .name').value = 'Posts'; document.querySelector('.filter-foot form').requestSubmit()`); // prettier-ignore
  await c1(change('#find', '', 'input'));
  await listed(5);
  await c1(`[...document.querySelectorAll('.filter-foot .pin button')].find((b) => b.textContent === 'Posts').click()`);
  await listed(3);
  assert.equal(await field(), 'method:POST');
});

test('a field of the bodies is a column until it is taken away', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t);
  const head = () => c1(`[...document.querySelectorAll('#view .head button')].map((b) => b.innerText.trim())`);
  const menu = `document.querySelector('#view .head').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }))`; // prettier-ignore
  await c1(menu);
  await c1(change('.field-form input', 'nothing', 'input'));
  await c1(`document.querySelector('.field-form').requestSubmit()`);
  assert.equal(await c1(`document.querySelector('.field-form input').getAttribute('aria-invalid')`), 'true');
  await c1(change('.field-form input', 'sent:$.event.type', 'input'));
  await c1(`document.querySelector('.field-form').requestSubmit()`);
  const listed = await until('the values', () => c1(rowsOf), (r) => r.some((x) => /\bmove\b/.test(x))); // prettier-ignore
  for (const type of ['start', 'move', 'end'])
    assert.equal(listed.filter((r) => r.includes(` ${type}`)).length, 1, type);
  assert.ok((await head()).includes('event.type'));
  await c1(`[...document.querySelectorAll('.field-form button')].find((b) => b.textContent.startsWith('×')).click()`);
  await until('the columns without it', head, (h) => !h.includes('event.type'));
});

test('a value in an open body becomes a column', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t);
  await c1(`[...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('POST')).click()`);
  const press = `(() => {
    const walk = document.createTreeWalker(document.querySelector('#detail .lines') ?? document.createElement('i'), NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) {
      if (!/start|move|end/.test(n.data)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const { left, top, width, height } = range.getBoundingClientRect();
      const at = { clientX: left + width / 2, clientY: top + height / 2 };
      n.parentElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...at }));
      return document.getElementById('menu').hidden ? '' : document.getElementById('menu').innerText;
    }
    return '';
  })()`; // prettier-ignore
  assert.match(await until('the menu', () => c1(press), Boolean), /^Column sent:\$\.event\.type$/);
  await c1(`document.querySelector('#menu button').click()`);
  await until('the values', () => c1(rowsOf), (r) => ['start', 'move', 'end'].every((type) => r.some((x) => x.includes(` ${type}`)))); // prettier-ignore
});

test('a click on a host leaves that host alone, and a row holds any text', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t, ['https://cdn.b.example/3?say=%22no%22']);
  const field = () => c1(`document.getElementById('find').value`);
  const listed = (n) => until(`${n} requests`, () => c1(rowsOf), (r) => r.length === n); // prettier-ignore
  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent.startsWith('Overview')).click()`);
  const host = `document.querySelector('[data-query="Network host:=b.example"]')`;
  await until('the hosts', () => c1(`!!${host}`), Boolean);
  await c1(`${host}.click()`);
  await until('the filter', field, (f) => f === 'host:=b.example');
  assert.match((await listed(1))[0], /b\.example/);

  await c1(`document.getElementById('rowed').click()`);
  assert.deepEqual(await c1(`['field', 'how', 'value'].map((name) => document.querySelector('.filter-row .' + name).value)`), ['host', 'is', 'b.example']); // prettier-ignore
  await c1(change('.filter-row .field', '', 'change'));
  await c1(change('.filter-row .value', 'say=%22no', 'input'));
  await listed(1);
  await c1(change('.filter-row .value', 'say="no', 'input'));
  assert.equal(await field(), 'say="no');
  await listed(0);
  await c1(change('.filter-row .value', '"no" way', 'input'));
  assert.equal(await field(), '"\\"no\\" way"');
  await c1(change('.filter-row .how', 'inside', 'change'));
  const wrong = () => c1(`document.querySelector('.filter-row .value').getAttribute('aria-invalid')`);
  assert.deepEqual([await wrong(), await field()], ['true', '']);
  await c1(change('.filter-row .value', 'sent:$.event.type=move', 'input'));
  assert.deepEqual([await wrong(), await field()], ['false', 'sent:$.event.type=move']);
  await listed(1);
});

test('a button for each kind of request, JS and WASM apart', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function a(){}');
  const kinds = {
    'b.js': 'text/javascript',
    'vm.wasm': 'application/wasm',
    'c.json': 'application/json',
    'd.woff2': 'font/woff2',
  };
  for (const [name, type] of Object.entries(kinds))
    site.request(at(1), `${HOME}${name}`, { answer: 'x', got: `content-type: ${type}\n` });
  const file = `${folderOf(t)}/kinds.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Network`);
  const all = await until('the requests', () => c1(rowsOf), (r) => r.length >= 5); // prettier-ignore
  const press = (title) =>
    c1(`[...document.querySelectorAll('#view .chips button')]
      .find((b) => b.innerText.startsWith(${JSON.stringify(title)})).click()`); // prettier-ignore
  const only = (title, name) =>
    until(
      title,
      () => c1(rowsOf),
      (r) => r.length > 0 && r.length < all.length && r.every((row) => row.includes(name)),
    );
  await press('WASM');
  assert.equal((await only('WASM', 'vm.wasm')).length, 1);
  await press('JS ');
  await until('JS', () => c1(rowsOf), (r) => r.some((row) => row.includes('b.js')) && r.every((row) => row.includes('.js'))); // prettier-ignore
  await press('Font');
  assert.equal((await only('Font', 'd.woff2')).length, 1);
  await press('All');
  await until('all again', () => c1(rowsOf), (r) => r.length === all.length); // prettier-ignore
  const titles = await c1(`[...document.querySelectorAll('#view .chips button')]
    .map((b) => b.innerText.replace(/\\s*\\d+$/, ''))`);
  assert.ok(!titles.some((title) => /Image|CSS|JS\/WASM/.test(title)), titles.join());
});
