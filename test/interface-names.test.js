// A person names a function and a parameter in the code. Both stand wherever the same thing does, and nowhere else.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { serveChanged } from './changed-server.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';
const CODE = 'function _0x3c(q){ return fetch(q) }\n_0x3c("/event"); x._0x3c(1);\n';

test('a name given in the code stands wherever the same thing does', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, CODE);
  site.request(at(1), `${HOME}event`, { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  let c1 = await browser.open(`${server.url}#Code`);
  const code = () => c1(`[...document.querySelectorAll('#view .line .text')].map((l) => l.innerText).join('\\n')`);
  // The right button on the first letter of a word, given the number of the time it stands there.
  const menuOn = (word, nth = 0) => c1(`(() => {
    const walk = document.createTreeWalker(document.querySelector('#view .lines'), NodeFilter.SHOW_TEXT);
    let left = ${nth};
    for (let n; (n = walk.nextNode()); ) for (let i = -1; (i = n.data.indexOf('${word}', i + 1)) >= 0; ) {
      if (left--) continue;
      const range = document.createRange();
      range.setStart(n, i); range.setEnd(n, i + 1);
      const { left: x, top, width, height } = range.getBoundingClientRect();
      n.parentElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x + width / 3, clientY: top + height / 2 }));
      return true;
    }
    return false;
  })()`); // prettier-ignore
  const menu = () => c1(`document.getElementById('menu').hidden ? '' : document.getElementById('menu').innerText.replace(/\\s+/g, ' ')`); // prettier-ignore
  const name = async (word) => {
    await c1(`document.querySelector('.name-menu .name').value = '${word}'`);
    await c1(`document.querySelector('.name-menu form').requestSubmit()`);
    await until('the menu to close', menu, (m) => !m);
  };

  await until('the code', code, (text) => text.includes('_0x3c'));
  assert.ok(await menuOn('_0x3c', 1));
  assert.match(await until('the form', menu, Boolean), /^_0x3c function, 2 places/);
  await name('sendEvent');
  const renamed = await until('the new name', code, (text) => text.includes('sendEvent'));
  assert.match(renamed, /function sendEvent\(q\)/);
  assert.match(renamed, /^\s*sendEvent\("\/event"\)/m);
  assert.match(renamed, /x\._0x3c\(1\)/, 'a property of something else keeps its name');

  // Behind a name that is longer than the one in the file, the pointer still means what it is on.
  assert.ok(await menuOn('q'));
  assert.match(await until('the form', menu, Boolean), /^q variable, 2 places/);
  await name('address');
  await until('the parameter', code, (text) => /sendEvent\(address\)[\s\S]*fetch\(address\)/.test(text));

  // The filter finds it by that name, in the page and in the worker that searches.
  const filter = (words) => c1(`(() => { const f = document.getElementById('find'); f.value = '${words}'; f.dispatchEvent(new Event('input')); })()`); // prettier-ignore
  const rows = () => c1(`document.querySelectorAll('#view .row').length`);
  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent.startsWith('Network')).click()`);
  await filter('fn:=sendEvent');
  await until('the request of the function', rows, (n) => n === 1);
  await filter('fn:=another');
  await until('no request', rows, (n) => n === 0);
  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent.startsWith('Execution')).click()`);
  await filter('fn:=sendEvent');
  await until('what the worker found', () => c1(`document.getElementById('view').innerText`), (text) => /sendEvent/.test(text)); // prettier-ignore

  c1 = await browser.open(`${server.url}#Code`);
  await until('both in a new page', code, (text) => /sendEvent\(address\)/.test(text));
  assert.equal(await c1(`document.querySelector('.given').title`), '_0x3c');
});

test('what a browser does not keep stays where it was typed, with the reason', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(site.script(`${HOME}a.js`, CODE)(1), `${HOME}event`, { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  let isOld = true;
  // The questions `names`, `names/new` and `names/<a line>`. names.js is a file of the page and stays.
  const isQuestion = (name) => /^names(\/|$)/.test(name);
  const url = await serveChanged(t, file, (name) => (isQuestion(name) && (isOld || name !== 'names/new') ? null : undefined)); // prettier-ignore
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${url}#Code`);
  const menu = () => c1(`document.getElementById('menu').hidden ? null : { said: document.querySelector('#menu .bad').innerText, typed: [...document.querySelectorAll('#menu .name, #menu textarea')].map((i) => i.value), color: document.querySelector('#menu [data-mark][aria-pressed=true]')?.dataset.mark }`); // prettier-ignore
  const said = (words) => until(words, menu, (m) => m?.said.includes(words));
  const open = (selector) => c1(`document.querySelector('${selector}').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }))`); // prettier-ignore

  // The first word of the code that has a name.
  await until('the code', () => c1(`(() => {
    const walk = document.createTreeWalker(document.querySelector('#view .lines') ?? document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) if (n.data.includes('_0x3c')) {
      const range = document.createRange();
      range.setStart(n, n.data.indexOf('_0x3c')); range.setEnd(n, n.data.indexOf('_0x3c') + 1);
      const { left, top, width, height } = range.getBoundingClientRect();
      n.parentElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + width / 3, clientY: top + height / 2 }));
      return true;
    }
  })()`), Boolean); // prettier-ignore
  await until('the form', menu, Boolean);
  await c1(`(() => { document.querySelector('#menu .name').value = 'sendEvent'; document.querySelector('#menu textarea').value = 'posts it'; document.querySelector('.name-form').requestSubmit(); })()`); // prettier-ignore
  await said('this build of the browser has no place for names and marks');
  // Longer than the page waits before it reads the names again and draws.
  await new Promise((r) => setTimeout(r, 4000));
  assert.deepEqual((await menu()).typed, ['sendEvent', 'posts it']);
  isOld = false;
  await c1(`document.querySelector('.name-form').requestSubmit()`);
  assert.deepEqual((await said('the browser did not answer')).typed, ['sendEvent', 'posts it']);

  await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent.startsWith('Network')).click()`);
  await until('the row', () => c1(`!!document.querySelector('#view .row[data-id]')`), Boolean);
  await open('#view .row[data-id]');
  await until('the form of a mark', menu, (m) => m?.typed.length === 1);
  await c1(`document.querySelector('.mark-form .name').value = 'the odd one'`);
  await c1(`document.querySelector('#menu [data-mark=red]').click()`);
  const marked = await said('the browser did not answer');
  assert.deepEqual([marked.typed, marked.color], [['the odd one'], 'red']);
});
