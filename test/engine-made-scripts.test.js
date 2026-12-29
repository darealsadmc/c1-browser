// A script that is watched takes along what it made: with eval, new Function, a timer with a text, a blob, a worker and
// a frame that is written from a text, also when those make more code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { callEvents, callGraph } from '../src/call-trace.js';
import { captureQuiet } from '../src/capture.js';
import { Store } from '../src/store.js';
import { madeNotes, traceRun } from '../src/trace-run.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const WAYS = ['byEval', 'inEval', 'byFunction', 'byTimer', 'byBlob', 'byWorker', 'inFrame', 'changing'];
const MAIN = `
function main() { return 1; }
main();
eval("function byEval() { return eval('function inEval() { return 2; } inEval()'); } byEval()");
new Function('function byFunction() { return 3; } return byFunction()')();
setTimeout('function byTimer() { return 4; } byTimer()', 0);
const blob = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
const script = document.createElement('script');
script.src = blob('function byBlob() { return 5; } byBlob()');
document.head.append(script);
new Worker(blob('function byWorker() { return 6; } byWorker()'));
const frame = document.createElement('iframe');
frame.srcdoc = '<script>function inFrame() { return 7; } inFrame()</' + 'script>';
document.documentElement.append(frame);
// Some scripts begin with another number of empty lines in each run.
eval('\\n'.repeat(lines) + 'function changing() { return 8; } changing()');
`;
const OTHER = 'function other() { return 9; } other(); eval("function byOther() { return 10; } byOther()")';

test(
  'what a watched script made is watched too, and the rest is named',
  { skip: !ours && 'this browser has no recorder', timeout: 120000 },
  async (t) => {
    const server = http.createServer((q, r) => {
      r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
      const page = `<!doctype html><title>t</title><script>var lines = 3;</script><script src=/main.js></script><script src=/other.js></script>`;
      r.end({ '/': page, '/main.js': MAIN, '/other.js': OTHER }[q.url] ?? '');
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-made-')));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      store.close?.();
      fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const id = await captureQuiet(store, `http://127.0.0.1:${server.address().port}/`, { args: ['--headless=new'] });
    const [{ id: script }] = store.all("SELECT id FROM scripts WHERE instance=? AND url LIKE '%/main.js'", id);
    const { recording, made } = await traceRun(store, id, {
      level: 'calls',
      parts: [{ source: MAIN }],
      follow: script,
    });
    const { functions } = callGraph(callEvents(recording.records));
    const names = new Set(functions.map((f) => f.fn.name));
    assert.ok(names.has('main'));
    assert.deepEqual(WAYS.filter((name) => !names.has(name)), []); // prettier-ignore
    assert.ok(!names.has('other') && !names.has('byOther'), 'another script is left alone');
    assert.deepEqual([made.unmet, made.unwatched, madeNotes(made)], [[], 0, []]);

    // As if the recorded page had made another text there.
    const row = store.all('SELECT id, hash FROM scripts WHERE instance=? AND maker=?', id, script);
    const changing = row.find(({ hash }) => store.get(hash).toString().includes('changing'));
    store.update('scripts', changing.id, { hash: store.put(Buffer.from('function changing() { return 8; }')) });
    const again = await traceRun(store, id, { level: 'calls', parts: [{ source: MAIN }], follow: script });
    assert.deepEqual([again.made.unmet, again.made.unwatched], [[changing.id], 1]);
    assert.match(madeNotes(again.made).join(), /did not come again .*were not watched/);
  },
);
