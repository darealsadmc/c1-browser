// Which request set a cookie, when nobody has a debugging interface open: pages, frames and moves to an address. The
// browser says the number of the request with each cookie since build 53.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchQuiet, testBuild } from '../src/browser.js';
import { RecordingReader } from '../src/recording.js';

const skip = !fs.existsSync(testBuild()) && 'needs our own browser build';

test(
  'two answers of one address are told apart by their request',
  { skip, timeout: 60000, todo: 'comes with build 53' },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
    const done = Promise.withResolvers();
    let frames = 0;
    const site = http.createServer((q, r) => {
      r.setHeader('content-type', 'text/html');
      r.setHeader('cache-control', 'no-store');
      if (q.url === '/frame') {
        // The first one asked is answered last, so neither order nor time says whose cookie it is.
        const n = ++frames;
        r.setHeader('set-cookie', [`same=${n}`, `hidden=${n}; HttpOnly`]);
        setTimeout(() => r.end(`frame ${n}`), n === 1 ? 400 : 0);
      } else if (q.url === '/') {
        r.writeHead(302, { location: '/on', 'set-cookie': 'hop=1' });
        r.end();
      } else if (q.url === '/on') {
        r.setHeader('set-cookie', 'hop=2');
        r.end(`<!doctype html><link rel=icon href="data:,"><iframe src=/frame></iframe><iframe src=/frame></iframe>
        <script>document.cookie = 'mine=1'; onload = () => setTimeout(() => fetch('/done'), 300);</script>`);
      } else {
        r.end();
        if (q.url === '/done') done.resolve();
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
      setTimeout(ok, 1000); // The network service says what became of a cookie a moment later
    });
    await browser.close();
    site.closeAllConnections();
    site.close();

    const reader = new RecordingReader();
    const records = [...reader.feed(fs.readFileSync(record)), ...reader.finish()].filter((r) => r.kind);
    const cookies = records.filter((r) => r.kind === 'CookieOutcome' && /^(same|hidden|hop|mine)$/.test(r.fields.name));
    const byServer = cookies.filter((r) => r.fields.name !== 'mine');
    assert.deepEqual(new Set(byServer.map((r) => `${r.fields.name}=${r.fields.value}`)).size, 6);
    for (const { fields } of byServer) {
      const answers = records.filter((r) => r.kind === 'NetworkResponse' && r.fields.task === fields.task);
      const line = new RegExp(`^set-cookie: ${fields.name}=${fields.value}(;|$)`, 'im');
      assert.ok(
        answers.some((r) => line.test(r.fields.headers ?? '')),
        `${fields.name}=${fields.value} is not in an answer of request ${fields.task}`,
      );
    }
    const mine = cookies.filter((r) => r.fields.name === 'mine');
    assert.ok(mine.length, 'the cookie of the script is told');
    assert.ok(
      mine.every((r) => r.fields.task === undefined && r.fields.request === undefined),
      'a script has no request',
    );
  },
);
