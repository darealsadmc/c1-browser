// The list of kept recordings on the C1 page, in our browser. scripts/interface.js answers what the engine cannot yet.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip, start, until } from './c1-page.js';
import { shop } from './shop.js';

test('one press opens a kept recording', { skip, timeout: 60000 }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-kept-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.writeFileSync(path.join(folder, 'shop.c1rec'), shop());
  const server = await serveInterface(path.join(folder, 'shop.c1rec'));
  t.after(server.close);
  const c1 = await (await start(t)).open(`${server.url}#Recordings`);
  const row = `document.querySelector('#view .row[data-kept]')`;
  const text = await until('the list', () => c1(`${row}?.innerText`), (s) => /shop\.example/.test(s)); // prettier-ignore
  assert.match(text, /\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
  await c1(`${row}.click()`);
  await until('the way back', () => c1(`document.getElementById('back').innerText`), (s) => /back to live/.test(s)); // prettier-ignore
  await until('its events', () => c1(`document.getElementById('view').innerText`), (s) => /API/.test(s) && !/Loading/.test(s)); // prettier-ignore
});
