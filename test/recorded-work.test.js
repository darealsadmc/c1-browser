// A page whose timer does nothing is done, although the recorder hears of each turn. See src/recorded-work.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { capture } from '../src/capture.js';
import { MAGIC, recordBytes } from '../src/record-writer.js';
import { RecordedWork } from '../src/recorded-work.js';
import { Store } from '../src/store.js';
import { folderOf } from './vm-loop.js';
import { findBrave, testBuild } from '../src/browser.js';

let sequence = 0;
const record = (kind, fields = {}) =>
  recordBytes({ kind, process: 7, stream: 1, realm: 1, time: 5, sequence: sequence++, fields });

test('idle turns and a few steps are no work, everything else is', (t) => {
  const file = path.join(folderOf(t), 'a.c1rec');
  fs.writeFileSync(file, MAGIC);
  const work = new RecordedWork(file);
  const says = (...records) => {
    fs.appendFileSync(file, Buffer.concat(records));
    return work.hasMore();
  };
  assert.equal(says(), false);
  assert.equal(says(record('StreamBegin')), true);
  assert.equal(says(), false, 'the same is not told twice');
  assert.equal(says(record('Turns'), record('Run'), record('Counts')), false);
  assert.equal(says(record('Turns'), record('ApiCall'), record('Run')), true);
  assert.equal(says(record('Steps', { value: Buffer.alloc(300) })), false);
  assert.equal(says(record('Steps', { value: Buffer.alloc(200_000) })), true, 'code that calculates');
  const half = record('RequestStart');
  assert.equal(says(half.subarray(0, 20)), false, 'not whole yet');
  assert.equal(says(half.subarray(20)), true);
  const many = Array.from({ length: 5000 }, () => record('Turns'));
  assert.equal(says(...many, record('CookieWrite')), true);
  assert.equal(says(...many), false);
});

const OURS = testBuild();
const skip = !fs.existsSync(OURS ?? findBrave()) && 'needs our own browser build';
const PAGES = {
  'a timer that does nothing': ['setInterval(() => { globalThis.x = 1 }, 300)', false],
  'a timer that sends something': ["let n = 0; setInterval(() => { fetch('/x' + n++) }, 700)", true],
};
for (const [name, [code, isBusy]] of Object.entries(PAGES))
  test(`a page with ${name} ${isBusy ? 'runs to the limit' : 'is done'}, also with a trace`, { skip }, async (t) => {
    const site = http.createServer((q, r) => {
      r.writeHead(200, { 'content-type': 'text/html' });
      r.end(q.url === '/' ? `<!doctype html><link rel=icon href="data:,"><script>${code}</script>` : 'ok');
    });
    await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-work-'));
    const store = new Store(folder);
    t.after(() => {
      store.close();
      fs.rmSync(folder, { recursive: true, force: true });
      site.close();
      site.closeAllConnections();
    });
    const url = `http://127.0.0.1:${site.address().port}/`;
    const id = await capture(store, url, { headless: true, timeout: 12000, recorded: () => {} });
    const gaps = store.all("SELECT what FROM gaps WHERE instance=? AND what='timeout'", id);
    assert.equal(gaps.length, isBusy ? 1 : 0);
  });
