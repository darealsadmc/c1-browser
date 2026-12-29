// A person names a function and a parameter in the code. Both stand wherever the same thing does, and nowhere else.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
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
  assert.ok(await menuOn('q)', 0));
  assert.match(await until('the form', menu, Boolean), /^q variable, 2 places/);
  await name('address');
  await until('the parameter', code, (text) => /sendEvent\(address\)[\s\S]*fetch\(address\)/.test(text));

  c1 = await browser.open(`${server.url}#Code`);
  await until('both in a new page', code, (text) => /sendEvent\(address\)/.test(text));
  assert.equal(await c1(`document.querySelector('.given').title`), '_0x3c');
});
