// Values that a page reads and writes without a function or an accessor: localStorage.name, getComputedStyle(x).color,
// navigator.plugins['PDF Viewer']. The recording has to count them like getItem() and getPropertyValue().
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchQuiet, testBuild } from '../src/browser.js';
import { Session } from '../src/session.js';

const skip = !fs.existsSync(testBuild()) && 'needs our own browser build';
const CODE = `
  const times = (n, f) => { for (let i = 0; i < n; i++) f(i); };
  const style = getComputedStyle(document.body);
  times(3, () => localStorage.getItem('id'));
  times(5, (i) => { localStorage.id = 'visitor ' + i; });
  times(7, () => localStorage.id);
  times(11, () => style.getPropertyValue('color'));
  times(13, () => style.color);
  times(17, () => navigator.plugins.item(0));
  times(19, () => navigator.plugins['PDF Viewer']);
  fetch('/done');`;

let counts;
async function counted(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const done = Promise.withResolvers();
  const site = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><link rel=icon href="data:,"><body><script>${CODE}</script>`);
    if (request.url === '/done') done.resolve();
  });
  await new Promise((ok) => {
    site.listen(0, '127.0.0.1', ok);
  });
  const record = path.join(dir, 'a.c1rec');
  const browser = launchQuiet(`http://127.0.0.1:${site.address().port}/`, { record, args: ['--headless=new'] });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await done.promise;
  await new Promise((ok) => {
    setTimeout(ok, 1500); // The last numbers are written a second later.
  });
  await browser.close();
  site.closeAllConnections();
  site.close();
  const session = new Session();
  session.feed(new Uint8Array(fs.readFileSync(record)));
  session.end();
  const all = {};
  for (const { name, n, world } of session.totals) {
    const owner = name.split('.')[0];
    if (!world) all[owner] = (all[owner] ?? 0) + n;
  }
  return all;
}

// Seen passing with build 52. An older one does not count these, and nothing in its answer says so.
const todo = 'needs build 52';
test('calls of the same objects are counted', { skip, timeout: 60000 }, async (t) => {
  counts = await counted(t);
  assert.ok(
    counts.Storage >= 3 && counts.CSSStyleDeclaration >= 11 && counts.PluginArray >= 17,
    JSON.stringify(counts),
  );
});
test('localStorage.name is counted when it is read', { skip }, () => assert.ok(counts.Storage >= 10));
test('localStorage.name is counted when it is written', { skip, todo }, () => assert.equal(counts.Storage, 15));
test('getComputedStyle().color is counted', { skip, todo }, () => assert.equal(counts.CSSStyleDeclaration, 24));
test('a plugin asked for by its name is counted', { skip, todo }, () => assert.equal(counts.PluginArray, 36));
