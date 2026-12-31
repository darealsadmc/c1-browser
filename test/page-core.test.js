// The analysis in Rust on chrome://c1, whose rules decide what may run there: WASM of ours may, and no text becomes code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { copyCore, copyInterface } from '../scripts/interface.js';
import { skip as noBrowser, start } from './c1-page.js';
import { skip as noCore } from './core.js';
import { INSIDE } from './frame-forms.js';
import { skip as noHook } from './hook.js';
import { folderOf, traceFile } from './vm-loop.js';

const skip = noBrowser || noHook || noCore;
const EVALS = `[() => eval('1'), () => new Function('return 1')()].map((run) => { try { return run(); } catch (e) { return e.name; } })`;
// Runs instead of the worker of the VM view, with the same rules.
const WORKER = `import { decodersFrom, dispatchFrom, pickerFoundBy, searchedBy } from './core.js';
  import { inJavaScript } from './decoders.js';
  import { dispatchInJavaScript } from './lift.js';
  import { Threads } from './step-threads.js';
  import { RecordingReader } from './recording.js';
  import { Buffer, readCore } from './platform.js';
  const recordsOf = () => {
    const threads = new Threads([]);
    for (const r of new RecordingReader().feed(Buffer.from(readCore('trace.c1rec')))) threads.take(r);
    return threads.sorted()[0];
  };
  const decoded = ({ numbers, calls, isWhole }) => [[...numbers], [...calls.keys()], isWhole];
  const place = (d) => d && [d.site, d.count, d.path, { ...d.fetch }, [...d.heads]];
  try {
    const [mine, theirs] = [recordsOf(), recordsOf()];
    const decoders = decodersFrom(mine);
    const dispatch = decoders && dispatchFrom(mine, decoders, {})?.dispatch;
    postMessage({
      by: [searchedBy(mine), pickerFoundBy(mine)],
      rust: decoders && [decoded(decoders), place(dispatch)],
      script: [decoded(inJavaScript(theirs)), place(dispatchInJavaScript(theirs))],
      evals: ${EVALS},
    });
  } catch (e) {
    postMessage({ error: e.stack });
  }`;

const PAGE = `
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

async function open(t) {
  const folder = folderOf(t);
  copyInterface(folder);
  copyCore(folder);
  const files = path.join(folder, 'c1-interface');
  fs.copyFileSync(await traceFile(t, `${INSIDE['in a variable']}\nf(7);`), path.join(files, 'trace.c1rec'));
  fs.writeFileSync(path.join(files, 'vm-worker.js'), WORKER);
  // The page makes no worker of another name and lets nobody else make one. What DevTools runs may do more than the
  // page, so the page tries everything itself.
  fs.appendFileSync(path.join(files, 'app.js'), PAGE);
  const browser = await start(t, { args: [`--c1-interface=${files}`] });
  return browser.open('chrome://c1');
}

test(
  'the worker of the VM view gets the answers of JavaScript from Rust',
  { skip, timeout: 60000, todo: 'comes with build 53' },
  async (t) => {
    const c1 = await open(t);
    const said = await c1(
      `new Promise((ok) => { const w = makeWorker(); w.onmessage = (e) => ok(e.data); w.onerror = (e) => ok({ error: e.message }); })`,
    );
    assert.equal(said.error, undefined);
    assert.ok(said.script[1], 'JavaScript found the program');
    assert.deepEqual(said.evals, ['EvalError', 'EvalError'], 'a text became code');
    assert.deepEqual(said.by, ['Rust', 'Rust']);
    assert.deepEqual(said.rust, said.script);
  },
);

test(
  'the page itself makes the core as well, and no text becomes code',
  { skip, timeout: 60000, todo: 'comes with build 53' },
  async (t) => {
    const c1 = await open(t);
    assert.deepEqual(await c1('evals'), ['EvalError', 'EvalError'], 'a text became code');
    const made = await c1('made');
    assert.ok(made.includes('answer') && made.includes('question'), String(made));
  },
);
