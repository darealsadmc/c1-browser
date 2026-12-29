// The interpreter hook in our own browser: a recorded page runs again, and every call inside a chosen script is
// there, though the page asked the browser for nothing in between.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrave } from '../src/browser.js';
import { callEvents, callGraph, leavesOutBound, programsOf, wasmEvents } from '../src/call-trace.js';
import { capture } from '../src/capture.js';
import { readRecording } from '../src/recording.js';
import { Shadow, codesOf, stepsOf } from '../src/shadow.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { traceRun } from '../src/trace-run.js';

const ours = fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface'));
const options = { skip: !ours && 'this browser has no recorder', timeout: 180000 };

const VM = `
  const program = new Uint8Array([3, 3, 1, 9, 9, 0]);
  function machine(bytes) {
    let pc = 0, sum = 0;
    for (;;) {
      const op = bytes[pc++];
      if (op === 0) return sum;
      if (op === 1) bytes.set([3, 4], 3);
      sum += op;
    }
  }
  function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
  function counter() { let shared = 0; return () => ++shared; }
  function odd(n) { if (n & 1) throw n; return n; }
  const next = counter();
  for (let i = 0; i < 40; i++) next();
  let caught = 0;
  for (let i = 0; i < 10; i++) try { odd(i); } catch { caught++; }
  globalThis.result = [fib(15), next(), caught, machine(program), Math.imul(6, 7)].join();`;
// Function f stores its number at 8, reads one byte of it and calls g, which adds 1.
// prettier-ignore
const WASM = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 6, 1, 96, 1, 127, 1, 127, 3, 3, 2, 0, 0, 5, 3, 1,
  0, 1, 7, 5, 1, 1, 102, 0, 1, 10, 26, 2, 7, 0, 32, 0, 65, 1, 106, 11, 16, 0, 65, 8,
  32, 0, 54, 2, 0, 65, 8, 45, 0, 0, 16, 0, 11,
];
const RESULT = '610,41,5,14,42';
const SITE = {
  '/': [
    'text/html',
    `<!doctype html><title>t</title><body><script src=/vm.js></script><script>
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([${WASM}])));
      const wasm = exports.f(300);
      const w = new Worker('/worker.js');
      w.onmessage = ({ data }) => fetch('/done?' + [result, wasm, data].join('/'));
      document.body.append(Object.assign(document.createElement('iframe'), { src: '/frame' }));
    </script>`,
  ],
  '/frame': ['text/html', '<!doctype html><script src=/vm.js></script>'],
  '/vm.js': ['text/javascript', VM],
  '/worker.js': ['text/javascript', "importScripts('/vm.js'); postMessage(result);"],
};

// Recorded once for all tests of this file.
let recorded;
function record() {
  recorded ??= (async () => {
    const server = http.createServer((q, r) => {
      const [type, body] = SITE[q.url] ?? ['text/plain', 'ok'];
      r.setHeader('content-type', type);
      r.end(body);
    });
    await new Promise((ok) => {
      server.listen(0, '127.0.0.1', ok);
    });
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-trace-')));
    const id = await capture(store, `http://127.0.0.1:${server.address().port}/`, { headless: true });
    server.closeAllConnections();
    server.close();
    const asked = store.all('SELECT url FROM requests WHERE instance=?', id).map((r) => decodeURIComponent(r.url));
    assert.ok(
      asked.some((u) => u.endsWith(`/done?${RESULT}/45/${RESULT}`)),
      asked.join(' '),
    );
    return { store, id };
  })();
  return recorded;
}
test.after(async () => {
  if (!recorded) return;
  const { store } = await recorded;
  store.close?.();
  fs.rmSync(store.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});
const start = VM.indexOf('function fib') + 'function fib'.length;

test('every call of a script, in a page, its frame and its worker', options, async () => {
  const { store, id } = await record();
  const { recording, traced, replay } = await traceRun(store, id, { level: 'calls', parts: [{ source: VM }] });
  assert.deepEqual(recording.problems, []);
  assert.equal(traced.length, 3);
  assert.ok(replay.same, 'the page did not notice');
  const { functions } = callGraph(callEvents(recording.records));
  const of = (name) => functions.filter((f) => f.fn.name === name);
  assert.deepEqual(
    of('fib').map((f) => [f.calls, f.returns]),
    Array(3).fill([1973, 1973]),
  );
  assert.deepEqual(
    of('odd').map((f) => [f.calls, f.returns, f.fails]),
    Array(3).fill([10, 5, 5]),
  );
  assert.deepEqual(
    of('counter').map((f) => f.calls),
    [1, 1, 1],
  );
  const places = of('fib').map((f) => `${f.fn.thread} ${f.fn.realm}`);
  assert.equal(new Set(places).size, 3, 'each is told apart by its thread and realm');
  assert.ok(functions.every((f) => f.fn.realm > 0));
});

test('only the chosen function, with every bytecode and the names closures share', options, async () => {
  const { store, id } = await record();
  const only = await traceRun(store, id, { level: 'calls+natives', parts: [{ source: VM, start, end: start + 1 }] });
  const events = [...callEvents(only.recording.records)];
  assert.deepEqual(new Set(events.filter((e) => e.fn).map((e) => e.fn.name)), new Set(['fib']));

  const { recording } = await traceRun(store, id, { level: 'steps', parts: [{ source: VM }] });
  const codes = [...codesOf(recording.records).values()];
  const machine = codes.find((c) => c.name === 'machine');
  const names = recording.records.filter((r) => r.kind === 'ContextNames').flatMap((r) => JSON.parse(r.fields.value));
  assert.ok(names.some(([, name]) => name === 'shared'));

  const { offset } = [...machine.at.values()].find((i) => i.name === 'GetKeyedProperty');
  const fetch = { start: machine.start, offset };
  const copied = await traceRun(store, id, { level: 'program', parts: [{ source: VM }], fetch });
  const page = programsOf(copied.recording.records).filter(
    (p) => p.thread === programsOf(copied.recording.records)[0].thread,
  );
  assert.deepEqual(
    page.slice(0, 2).map((p) => [p.fresh, p.elements]),
    [
      [null, [3, 3, 1, 9, 9, 0]],
      [3, [3, 3, 1, 3, 4, 0]],
    ],
  );
});

// The page and its frame share one script in one thread, so V8 has the code once and each has functions of its own.
test('every step belongs to the page, the frame or the worker that ran it', options, async () => {
  const { store, id } = await record();
  const { recording } = await traceRun(store, id, { level: 'steps', parts: [{ source: VM }] });
  const threadOf = (r) => `${r.process}:${r.stream}`;
  const urls = new Map();
  for (const r of recording.records)
    // Code of the browser itself has a realm without an address.
    if (r.kind === 'RealmBegin' && r.fields.url) urls.set(`${threadOf(r)}:${r.realm}`, new URL(r.fields.url).pathname);
  const calls = {};
  for (const [thread, records] of Map.groupBy(recording.records, threadOf)) {
    if (!records.some((r) => r.kind === 'Steps')) continue;
    const pages = new Map(records.filter((r) => r.kind === 'FunctionCode').map((r) => [r.fields.object, r.realm]));
    const shadow = new Shadow(records, {
      enter: ({ code }) => {
        const url = urls.get(`${thread}:${pages.get(code.number)}`);
        if (code.name === 'fib') calls[url] = (calls[url] ?? 0) + 1;
      },
    });
    shadow.run(stepsOf(records));
    assert.equal(shadow.odd, 0);
  }
  assert.deepEqual(calls, { '/': 1973, '/frame': 1973, '/worker.js': 1973 });
});

test('calls and memory of a WASM module', options, async () => {
  const { store, id } = await record();
  const { recording } = await traceRun(store, id, { level: 'wasm', parts: [{ source: Uint8Array.from(WASM) }] });
  const events = [...wasmEvents(recording.records)].map((e) => [
    e.do,
    e.fn?.index ?? e.value ?? e.address,
    ...(e.bytes ? [[...e.bytes]] : []),
  ]);
  assert.deepEqual(events, [
    ['call', 1],
    ['write', 8, [44, 1, 0, 0]],
    ['read', 8, [44]],
    ['call', 0],
    ['returns', 45],
    ['returns', 45],
  ]);
});

test('the verb for people and agents gives the same numbers', options, async () => {
  const { store, id } = await record();
  const { call } = harness(store, { typed: false });
  const [{ id: script }] = store.all("SELECT id FROM scripts WHERE instance=? AND url LIKE '%/vm.js'", id);
  const told = await call('trace', { id, script });
  const fibs = told.functions.filter((f) => f.function.name === 'fib');
  assert.deepEqual(
    fibs.map((f) => [f.calls, f.returned]),
    Array(3).fill([1973, 1973]),
  );
  assert.ok(fibs.every((f) => f.function.url.endsWith('/vm.js') && f.function.from === start));
  assert.equal(told.cut, undefined);
  assert.equal(told.not_counted, undefined);
  // Either the engine counts bound built-in functions, or the answer says that it does not.
  const { recording } = await traceRun(store, id, { level: 'calls+natives', parts: [{ source: VM }] });
  const natives = await call('trace', { id, script, level: 'calls+natives' });
  assert.equal(natives.not_counted !== undefined, leavesOutBound(recording.records));
  await assert.rejects(call('trace', { id, script: 999 }), /no script 999/);
});

test('a replay without a trace has nothing of it', options, async () => {
  const { store, id } = await record();
  const again = store.instance(id);
  let kinds;
  const recorded = (file) => {
    kinds = new Set(readRecording(fs.readFileSync(file)).records.map((r) => r.kind));
  };
  await capture(store, again.url, { headless: true, replay: again, recorded });
  assert.ok(kinds.has('ApiCall'));
  assert.deepEqual(
    ['Traced', 'Calls', 'Steps', 'FunctionCode', 'WasmSteps'].filter((k) => kinds.has(k)),
    [],
  );
});
