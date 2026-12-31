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

// Records the page. `run` replays it with `main.js` and all that it made watched, and gives the names of the functions
// that were seen. `change` can alter the session before that.
async function watching(t, main, { other = OTHER, change = () => {} } = {}) {
  const server = http.createServer((q, r) => {
    r.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript');
    const files = '<script src=/main.js></script><script src=/other.js></script>';
    const page = `<!doctype html><title>t</title><script>var lines = 3;</script>${files}`;
    r.end({ '/': page, '/main.js': main, '/other.js': other }[q.url] ?? '');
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
  const run = async () => {
    const { recording, made } = await traceRun(store, id, {
      level: 'calls',
      parts: [{ source: main }],
      follow: script,
    });
    const { functions } = callGraph(callEvents(recording.records));
    return { made, names: new Set(functions.map((f) => f.fn.name)) };
  };
  change({ store, id, script });
  return { store, id, script, run };
}

test(
  'what a watched script made is watched too, and the rest is named',
  { skip: !ours && 'this browser has no recorder', timeout: 120000 },
  async (t) => {
    const { store, id, script, run } = await watching(t, MAIN);
    const { made, names } = await run();
    assert.ok(names.has('main'));
    assert.deepEqual(WAYS.filter((name) => !names.has(name)), []); // prettier-ignore
    assert.ok(!names.has('other') && !names.has('byOther'), 'another script is left alone');
    assert.deepEqual([made.unmet, made.unwatched, madeNotes(made)], [[], 0, []]);

    // As if the recorded page had made another text there. Build 53 watches it all the same, because of who made it.
    const row = store.all('SELECT id, hash FROM scripts WHERE instance=? AND maker=?', id, script);
    const changing = row.find(({ hash }) => store.get(hash).toString().includes('changing'));
    store.update('scripts', changing.id, { hash: store.put(Buffer.from('function changing() { return 8; }')) });
    const again = await run();
    assert.deepEqual([again.made.unmet, again.made.unwatched], [[changing.id], again.names.has('changing') ? 0 : 1]);
    assert.match(madeNotes(again.made).join(), /did not come again/);
  },
);

// Every text that the recording has of a made script is another one than the replay will make, as if each had a number
// in it that is new in every run.
function renumber({ store, id, script }) {
  const rows = store.all('SELECT id, hash FROM scripts WHERE instance=? AND maker IS NOT NULL AND id<>?', id, script);
  assert.ok(rows.length > 3, 'the recording has made scripts');
  for (const { id: one, hash } of rows)
    store.update('scripts', one, { hash: store.put(Buffer.from(`${store.get(hash)}\n// ${one * 7919}`)) });
}
const NEW_TEXTS = {
  'two levels of eval': [
    `eval("function first() { return eval('function second() { return 2; } second()'); } first()");
    new Function("return new Function('function third() { return 3; } return third()')()")();
    setTimeout('function fourth() { return 4; } fourth()', 0);`,
    ['first', 'second', 'third', 'fourth'],
  ],
  'two hundred small ones': [
    `for (let n = 0; n < 200; n++) eval('function small' + n + '() { return ' + n + '; } small' + n + '()');`,
    Array.from({ length: 200 }, (_, n) => `small${n}`),
  ],
  'a script element with a text': [
    `const s = document.createElement('script');
    s.textContent = 'function inline() { return eval("function deeper() { return 2; } deeper()"); } inline()';
    document.head.append(s);`,
    ['inline', 'deeper'],
  ],
  'blobs, data addresses, workers and a frame': [
    `const blob = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const data = (code) => 'data:text/javascript,' + encodeURIComponent(code);
    const load = (src) => document.head.append(Object.assign(document.createElement('script'), { src }));
    load(blob('function byBlob() { return eval("function inBlob() { return 1; } inBlob()"); } byBlob()'));
    load(data('function byData() { return 2; } byData()'));
    new Worker(blob('function blobWorker() { return 3; } blobWorker()'));
    new Worker(data('function dataWorker() { return 4; } dataWorker()'));
    import(blob('function byImport() { return 5; } byImport()'));
    const frame = document.createElement('iframe');
    frame.setAttribute('srcdoc', '<script>function inFrame() { return 6; }\\r\\ninFrame()</' + 'script>');
    document.documentElement.append(frame);`,
    ['byBlob', 'inBlob', 'byData', 'blobWorker', 'dataWorker', 'byImport', 'inFrame'],
  ],
};
for (const [name, [main, functions]] of Object.entries(NEW_TEXTS))
  test(
    `made scripts are watched by who made them, whatever their text is: ${name}`,
    { skip: !ours && 'this browser has no recorder', timeout: 120000, todo: 'comes with build 53' },
    async (t) => {
      const code = main.replaceAll('const ', 'var ');
      const other = code.replace(/\b(first|second|third|fourth|small|inline|deeper|\w+Worker|(by|in)[A-Z]\w+)\b(?!Text)/g, 'not$1').replace("'function small'", "'function notsmall'").replace("} small'", "} notsmall'"); // prettier-ignore
      const { run } = await watching(t, code, { other, change: renumber });
      const { made, names } = await run();
      assert.deepEqual(functions.filter((one) => !names.has(one)), []); // prettier-ignore
      assert.deepEqual([...names].filter((one) => one?.startsWith('not')), []); // prettier-ignore
      assert.equal(made.unwatched, 0);
    },
  );
