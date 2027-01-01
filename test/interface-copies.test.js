// The buttons that copy a request: all of a long body, each shell by its name, and a word when something is missing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

const HOME = 'https://shop.example/';
const LONG = 'long body '.repeat(30_000);

test('a request is copied whole or not at all', { skip, timeout: 60000 }, async (t) => {
  const site = new Site();
  site.request(null, `${HOME}whole`, { method: 'POST', body: LONG });
  site.request(null, `${HOME}short`, { method: 'POST', body: 'abc', headers: 'Content-Length: 1240\n' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${server.url}#Network`);
  await c1(`navigator.clipboard.writeText = async (text) => { window.copied = text; }`);
  const open = async (name) => {
    await until('the row', () => c1(`(() => { const row = [...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${name}')); row?.click(); return !!row; })()`), Boolean); // prettier-ignore
    await until('its buttons', () => c1(`document.querySelector('.address')?.title.endsWith('${name}') && (document.querySelector('.copies').click(), document.querySelectorAll('#menu [data-copy]:enabled').length)`), (n) => n === 6); // prettier-ignore
  };
  // The menu closes when something was copied.
  const press = (name) => c1(`if (document.getElementById('menu').hidden) document.querySelector('.copies').click(); document.querySelector('[data-copy="${name}"]').click()`); // prettier-ignore
  const said = (name) => c1(`document.querySelector('[data-copy="${name}"]').innerText`);

  await open('whole');
  for (const [name, begin] of [
    ['cURL (bash)', /^printf %s 'long/],
    ['cURL (PowerShell)', /^& \{/],
    ['fetch', /^await fetch/],
  ]) {
    // prettier-ignore
    await c1('window.copied = undefined');
    await press(name);
    const text = await until(name, () => c1('window.copied'), (s) => typeof s === 'string'); // prettier-ignore
    assert.match(text, begin);
    assert.ok(
      text.includes(LONG) || text.includes(Buffer.from(LONG).toString('base64')),
      `${name} has all of the body`,
    );
  }
  await c1('window.copied = undefined');
  await press('cURL (cmd)');
  await until('where to go instead', () => said('cURL (cmd)'), (s) => /PowerShell/.test(s)); // prettier-ignore

  await open('short');
  await press('cURL (bash)');
  await until('what is missing', () => said('cURL (bash)'), (s) => s === '1,237 bytes missing'); // prettier-ignore
  assert.equal(await c1('window.copied'), undefined);
  await press('cURL (bash)');
  await until('its name again', () => said('cURL (bash)'), (s) => s === 'cURL (bash)'); // prettier-ignore

  // Closed before the body came: nothing is copied any more.
  await open('whole');
  await c1(
    `(document.querySelector('[data-copy="fetch"]').click(), document.querySelector('.request-head .close').click())`,
  );
  await open('short');
  await press('fetch');
  await until('the answer after it', () => said('fetch'), (s) => /missing/.test(s)); // prettier-ignore
  assert.equal(await c1('window.copied'), undefined, 'closed before the body came');
});
