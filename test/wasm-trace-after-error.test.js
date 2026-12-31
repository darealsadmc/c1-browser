// A WebAssembly function that a trap has ended calls nothing any more, also when the next one begins deeper
// on the stack.
import assert from 'node:assert/strict';
import test from 'node:test';
import { wasmEvents } from '../src/call-trace.js';
import { traceRun } from '../src/trace-run.js';
import { skip } from './c1-page.js';
import { page, site } from './replay-site.js';

// `traps` is one `unreachable`, `adds` gives its number and 1 more.
// prettier-ignore
const WASM = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 6, 1, 96, 1, 127, 1, 127, 3, 3, 2, 0, 0, 7, 9, 2, 1, 116, 0, 0, 1, 103, 0, 1,
  10, 13, 2, 3, 0, 0, 11, 7, 0, 32, 0, 65, 1, 106, 11,
];
const CODE = `const { exports } = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([${WASM}])));
  try { exports.t(1); } catch { out.isCaught = true; }
  out.sums = [5].map((n) => [n].map((m) => exports.g(m))[0]);
  send();`;

test(
  'after a caught trap the next WebAssembly function has no caller',
  { skip, timeout: 120000, todo: 'needs build 52' },
  async (t) => {
    const visit = await site(t, page(CODE));
    const { store, id, given } = await visit();
    assert.deepEqual(given, { isCaught: true, sums: [6] });
    const { recording } = await traceRun(store, id, { level: 'wasm', parts: [{ source: Uint8Array.from(WASM) }] });
    assert.deepEqual(
      [...wasmEvents(recording.records)].map((e) => [e.do, e.fn?.index ?? e.value ?? e.count]),
      [
        ['call', 0],
        ['fails', 1],
        ['call', 1],
        ['returns', 6],
      ],
    );
  },
);
