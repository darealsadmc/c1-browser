// The analysis in Rust on chrome://c1, whose rules decide what may run there: WASM of ours may, and no text becomes code.
// It gives the same there as in Node.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { copyCore, copyInterface } from '../scripts/interface.js';
import { skip as noBrowser, start } from './c1-page.js';
import { skip as noCore } from './built-core.js';
import { INSIDE } from './frame-forms.js';
import { skip as noHook } from './hook.js';
import { folderOf, traceFile } from './vm-loop.js';
import { decodersFrom, dispatchFrom } from '../src/core.js';
import { traceOf } from '../src/step-traces.js';

const skip = noBrowser || noHook || noCore;
const EVALS = `[() => eval('1'), () => new Function('return 1')()].map((run) => { try { return run(); } catch (e) { return e.name; } })`;
// These run instead of the worker of the VM view, with the same rules.
const RECORDS = `import { decodersFrom, dispatchFrom, searchedBy } from './core.js';
  import { Threads } from './step-threads.js';
  import { RecordingReader } from './recording.js';
  import { Buffer, readCore } from './platform.js';
  const recordsOf = () => {
    const threads = new Threads([]);
    for (const r of new RecordingReader().feed(Buffer.from(readCore('trace.c1rec')))) threads.take(r);
    return threads.sorted()[0];
  };`;
// The decoders and the place that picks the code of a VM
const found = (records, { decodersFrom, dispatchFrom }) => {
  const decoders = decodersFrom(records);
  const { dispatch } = (decoders && dispatchFrom(records, decoders, {})) ?? {};
  return [
    decoders && [[...decoders.numbers], [...decoders.calls.keys()], decoders.isWhole],
    dispatch && [dispatch.site, dispatch.count, dispatch.path, { ...dispatch.fetch }, [...dispatch.heads]],
  ];
};
const WORKER = `${RECORDS}
  const found = ${found};
  try {
    const records = recordsOf();
    const answers = found(records, { decodersFrom, dispatchFrom });
    postMessage({ by: searchedBy(records), answers, evals: ${EVALS} });
  } catch (e) {
    postMessage({ error: e.stack });
  }`;

// A worker that computes hears no message, only what lies in memory that the page shares with it.
const STOPPED = `import { watched } from './limit.js';
  ${RECORDS}
  onmessage = ({ data: stops }) => {
    const records = recordsOf();
    const tell = ({ stage, part }) => postMessage({ stage, part });
    watched({ tell, often: 0, stops: () => Atomics.load(stops, 0) });
    let ended;
    try {
      decodersFrom(records);
    } catch (e) {
      ended = e.message;
    }
    postMessage({ ended, isWhole: decodersFrom(records)?.isWhole, by: searchedBy(records) });
  };`;
const LONG = 'let n = 0, s = 0; while (n < 400000) { s = (s * 31 + n) % 65521; n++; } s';

const PAGE = `
globalThis.stopped = () => new Promise((ok) => {
  const [worker, stops, heard] = [makeWorker(), new Int32Array(new SharedArrayBuffer(4)), []];
  worker.onmessage = ({ data }) => {
    if (!('part' in data)) return ok({ ...data, heard });
    heard.push(data.part);
    if (data.part > 0.1) Atomics.store(stops, 0, 1);
  };
  worker.onerror = (e) => ok({ error: e.message });
  worker.postMessage(stops);
});
globalThis.makeWorker = () => new Worker(policy.createScriptURL('vm-worker.js'), { type: 'module' });
globalThis.evals = ${EVALS};
globalThis.made = new Promise((ok) => {
  const r = new XMLHttpRequest(); // Pages at chrome:// addresses may not use fetch().
  r.open('GET', 'c1-core.wasm');
  r.responseType = 'arraybuffer';
  r.onloadend = () => ok(r.response);
  r.send();
}).then((b) => WebAssembly.compile(b))
  .then((m) => WebAssembly.Module.exports(m).map((e) => e.name), (e) => e.message);`;

const SOURCE = `${INSIDE['in a variable']}\nf(7);`;
async function open(t, worker = WORKER, source = SOURCE) {
  const folder = folderOf(t);
  copyInterface(folder);
  copyCore(folder);
  const files = path.join(folder, 'c1-interface');
  fs.copyFileSync(await traceFile(t, source), path.join(files, 'trace.c1rec'));
  fs.writeFileSync(path.join(files, 'vm-worker.js'), worker);
  // The page makes no worker of another name and lets nobody else make one. What DevTools runs may do more than the
  // page, so the page tries everything itself.
  fs.appendFileSync(path.join(files, 'app.js'), PAGE);
  const browser = await start(t, { args: [`--c1-interface=${files}`] });
  return browser.open('chrome://c1');
}

test('the worker of the VM view gets the same answers from the core as Node', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t);
  const said = await c1(
    `new Promise((ok) => { const w = makeWorker(); w.onmessage = (e) => ok(e.data); w.onerror = (e) => ok({ error: e.message ?? 'a file or a name of it is missing' }); })`,
  );
  assert.equal(said.error, undefined);
  assert.deepEqual(said.evals, ['EvalError', 'EvalError'], 'a text became code');
  assert.equal(said.by, 'Rust');
  const [records] = await traceOf(SOURCE);
  const here = found(records, { decodersFrom, dispatchFrom });
  assert.ok(here[1], 'the program was found');
  assert.deepEqual(said.answers, JSON.parse(JSON.stringify(here)));
});

test('the page itself makes the core as well, and no text becomes code', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t);
  assert.deepEqual(await c1('evals'), ['EvalError', 'EvalError'], 'a text became code');
  const made = await c1('made');
  assert.ok(made.includes('answer') && made.includes('question'), String(made));
});

test(
  'the page stops the core while it computes, and the next question is answered',
  { skip, timeout: 60000, todo: 'the engine does not keep the page apart from others yet, #437' },
  async (t) => {
    const c1 = await open(t, STOPPED, LONG);
    const { error, ended, isWhole, by, heard } = await c1('stopped()');
    assert.equal(error, undefined);
    assert.equal(by, 'Rust');
    assert.match(ended, /^Stopped at step \d+ of the trace, \d+ %/);
    assert.ok(heard.length > 2 && heard[0] < 0.1, String(heard.slice(0, 5)));
    assert.equal(isWhole, true);
  },
);
