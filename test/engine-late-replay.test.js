// A replay is ended when its time is over. A script that was not reached may then only have been late, and that is told.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { captureQuiet } from '../src/capture.js';
import { Store } from '../src/store.js';
import { traceRun, unreached } from '../src/trace-run.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const page = (script) => `<!doctype html><title>t</title><link rel="icon" href="data:,"><script>${script}</script>`;
const PAGES = {
  '/quiet': page('navigator.language'),
  '/busy': page('setInterval(() => { document.title = navigator.language + performance.now(); }, 20);'),
};
const NOWHERE = [{ source: 'function nobody() { return "is this" } nobody();' }];

test(
  'a replay that was still running at its end is told from one that ended by itself',
  { skip: !ours && 'this browser has no recorder', timeout: 150000, todo: 'not seen passing yet' },
  async (t) => {
    const server = http.createServer((q, r) => {
      r.writeHead(PAGES[q.url] ? 200 : 404, { 'content-type': 'text/html' });
      r.end(PAGES[q.url] ?? '');
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-late-')));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      store.close();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const replayOf = async (name, seconds) => {
      const address = `http://127.0.0.1:${server.address().port}${name}`;
      const id = await captureQuiet(store, address, { timeout: 4000, args: ['--headless=new'] });
      return traceRun(store, id, { level: 'calls', parts: NOWHERE }, { seconds });
    };
    const quiet = await replayOf('/quiet', 60);
    assert.deepEqual([quiet.traced.length, quiet.late], [0, undefined]);
    assert.doesNotMatch(unreached(quiet), /ended after/);
    const busy = await replayOf('/busy', 10);
    assert.deepEqual([busy.traced.length, busy.late], [0, 10]);
    assert.match(unreached(busy), /ended after 10 seconds, while the page was still at work/);
  },
);
