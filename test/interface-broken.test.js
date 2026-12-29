// A page that cannot read its recording says why, instead of loading for ever.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { skip, start, until } from './c1-page.js';
import { serveChanged } from './changed-server.js';
import { Site } from './shop.js';
import { folderOf } from './vm-loop.js';

async function served(t, change) {
  const site = new Site();
  site.request(null, 'https://shop.example/', { answer: 'x' });
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, site.end());
  const url = await serveChanged(t, file, change);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  const c1 = await browser.open(`${url}#Network`);
  return { view: () => c1(`document.getElementById('view').innerText`), state: () => c1(`document.getElementById('state').innerText`) }; // prettier-ignore
}

test('a worker that misses a file says so and stays with it', { skip, timeout: 60000 }, async (t) => {
  // Only the worker imports bindings.js.
  const { view, state } = await served(t, (name) => (name === 'bindings.js' ? null : undefined));
  const said = await until('the reason', view, (s) => /cannot be read/.test(s));
  assert.match(said, /worker\.js or a file it imports did not load/);
  await new Promise((r) => setTimeout(r, 1500));
  assert.match(await view(), /did not load/);
  assert.match(await state(), /cannot be read/);
});

test('a page that fails while it starts says where', { skip, timeout: 60000 }, async (t) => {
  const { view } = await served(t, (name) => (name === 'jobs.js' ? `export class Jobs {
    clear() { throw new Error('odd start'); }
  }` : undefined)); // prettier-ignore
  assert.match(await until('the reason', view, (s) => /odd start/.test(s)), /cannot be read[^]*odd start\s+jobs\.js:2/);
});

test('a worker that says nothing is named, with the time', { skip, timeout: 60000 }, async (t) => {
  const { view } = await served(t, (name) => (name === 'worker.js' ? 'onmessage = () => {};' : undefined));
  assert.match(await until('the time', view, (s) => /No answer/.test(s), 30), /No answer from worker\.js for \d+ s/);
});
