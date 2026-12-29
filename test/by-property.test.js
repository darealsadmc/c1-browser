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
  times(23, () => { sessionStorage['7'] = 'x'; });
  times(29, () => sessionStorage[7]);
  times(31, () => navigator.mimeTypes[0]);
  const frame = document.body.appendChild(document.createElement('iframe'));
  frame.onload = () => {
    const worker = new Worker('/worker.js');
    worker.onmessage = ({ data }) => fetch('/done?worker=' + data);
  };
  frame.src = '/frame';`;

// The same in a frame. A worker has no localStorage, no plugins and no styles, so nothing can be missing there.
const FRAME = `
  localStorage.framed = 'frame value';
  localStorage.framed;
  'framed' in localStorage;
  Object.keys(localStorage);
  delete localStorage.framed;
  sessionStorage['other'] = 'second value';
  sessionStorage.other;
  getComputedStyle(document.body)['color'];
  document.body.style.color = 'red';
  navigator.plugins['PDF Viewer'];
  navigator.mimeTypes['application/pdf'];
  fetch('/framed');`;
const WORKER =
  "postMessage(['localStorage', 'sessionStorage', 'getComputedStyle'].filter((name) => name in self).concat(navigator.plugins ?? []))";

let counts;
let framed;
let inWorker;
async function counted(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const done = Promise.withResolvers();
  const site = http.createServer((request, response) => {
    if (request.url === '/worker.js') {
      response.setHeader('content-type', 'text/javascript');
      response.end(WORKER);
      return;
    }
    const code = request.url === '/frame' ? FRAME : CODE;
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><link rel=icon href="data:,"><body><script>${code}</script>`);
    if (request.url.startsWith('/done')) {
      inWorker = new URL(request.url, 'http://x').searchParams.get('worker');
      done.resolve();
    }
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
  framed = session.items
    .filter((i) => i.kind === 'take' && i.url.endsWith('/frame') && / by name|listed/.test(i.how))
    .map(({ id, name, how }) => ({ name, how, given: session.raws.get(id)?.args ?? [] }));
  const all = {};
  for (const { name, n, world, url } of session.totals) {
    if (url?.endsWith('/frame')) continue;
    const owner = name.split('.')[0];
    if (!world) all[owner] = (all[owner] ?? 0) + n;
  }
  return all;
}

test('calls of the same objects are counted', { skip, timeout: 60000 }, async (t) => {
  counts = await counted(t);
  assert.ok(
    counts.Storage >= 3 && counts.CSSStyleDeclaration >= 11 && counts.PluginArray >= 17,
    JSON.stringify(counts),
  );
});
test('localStorage.name is counted when it is read', { skip }, () => assert.ok(counts.Storage >= 10));
test('localStorage.name is counted when it is written', { skip }, () => assert.ok(counts.Storage >= 15));
test('getComputedStyle().color is counted', { skip }, () => assert.equal(counts.CSSStyleDeclaration, 24));
test('a plugin asked for by its name is counted', { skip }, () => assert.equal(counts.PluginArray, 36));
test('entries that are named by a number are counted', { skip, todo: 'comes with build 53' }, () =>
  assert.deepEqual([counts.Storage, counts.MimeTypeArray], [15 + 23 + 29, 31]),
);

const did = (name, how, key) => framed.some((i) => i.name === name && i.how === how && (!key || i.given[0] === key));
test('a frame is recorded like the page, with name and value', { skip }, () => {
  assert.ok(did('Storage.setItem', 'set by name', 'framed'), JSON.stringify(framed));
  assert.ok(did('Storage.getItem', 'read by name', 'framed'));
  assert.ok(did('Storage.removeItem', 'deleted by name', 'framed'));
  assert.ok(did('Storage.setItem', 'set by name', 'other') && did('Storage.getItem', 'read by name', 'other'));
  assert.ok(did('CSSStyleDeclaration.getPropertyValue', 'read by name', 'color'));
  assert.ok(did('PluginArray.namedItem', 'read by name', 'PDF Viewer'));
  assert.ok(did('MimeTypeArray.namedItem', 'read by name', 'application/pdf'));
});
test('a worker has none of them', { skip }, () => assert.equal(inWorker, ''));
test(
  'looking for a name, listing names and setting a style are recorded',
  { skip, todo: 'comes with build 53' },
  () => {
    assert.ok(did('Storage.in', 'looked for by name', 'framed') && did('Storage.keys', 'listed'));
    assert.ok(did('CSSStyleDeclaration.setProperty', 'set by name', 'color'));
  },
);
