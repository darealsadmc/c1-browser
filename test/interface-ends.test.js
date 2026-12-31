// The API view of the C1 page says where the answers of the browser went.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { shop } from './shop.js';

test('an API stands with the hosts that got its answer', { skip, timeout: 60000 }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-ends-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'shop.c1rec');
  const extra = (site, at) => site.read(at(5), 'Navigator', 'get webdriver', false);
  fs.writeFileSync(file, shop({ extra }));
  const server = await serveInterface(file);
  t.after(server.close);
  const c1 = await (await start(t, { args: ['--window-size=1400,900'] })).open(`${server.url}#Network`);
  // What the chip said since the view was opened, also while nothing was counted yet.
  await c1(`window.said = new Set(); new MutationObserver(() => {
    for (const b of document.querySelectorAll('#view .chips button')) if (/^Goes to/.test(b.textContent)) said.add(b.textContent);
  }).observe(document.body, { subtree: true, childList: true, characterData: true })`);
  await c1("[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'API').click()");
  const row = (api) => `document.querySelector('#view [data-api="${api}"]')?.innerText ?? ''`;
  await until('the host', () => c1(row('Navigator.userAgent')), (s) => /collect\.example/.test(s)); // prettier-ignore
  const said = await c1('[...said]');
  assert.deepEqual([said[0], said.filter((text) => !/^Goes to (…|\d+)$/.test(text))], ['Goes to …', []]);
  assert.doesNotMatch(await c1(row('Navigator.webdriver')), /collect\.example/);
  await c1(`[...document.querySelectorAll('#view button')].find((b) => /^Goes to/.test(b.innerText)).click()`);
  await until('only those', () => c1(row('Navigator.webdriver')), (s) => s === ''); // prettier-ignore
  assert.match(await c1(row('Screen.width')), /collect\.example/);
});
