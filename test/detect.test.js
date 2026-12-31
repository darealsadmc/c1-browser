// Is it a VM? Scored on VMs in several styles, on code that only looks like one, and on real libraries if a Brave
// checkout is here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generate } from '../bench/vm.js';
import { no, yes } from '../bench/lookalikes.js';
import { detect } from '../src/detect.js';
import { eventsFrom } from '../src/trace.js';
import { run, skip } from './hook.js';

const inputs = [
    [9, 14, 3, 27, 8, 1, 30, 22, 5],
    [12, 7, 33, 2, 19, 40, 6, 11, 28],
  ],
  library = process.env.C1_LIBRARIES ?? 'C:/src/c1/src/brave/node_modules/.pnpm';
async function verdicts(source) {
  const [a, b] = await Promise.all(inputs.map(async (i) => eventsFrom((await run(source(i), true)).recording)));
  return { once: detect(a)[0]?.verdict ?? 'nothing', found: detect(a, b)[0] };
}
const mine = (dispatch, hideFetch) => (i) =>
  `${generate({ seed: 5, dispatch, hideFetch, worker: false }).script};solve([${i}])`;

test('VMs are recognised, and one run is never enough to be sure', { skip }, async () => {
  // `stack` and `masked` are too short to show a choice between two paths; `text` hides its program in a string.
  const expected = {
    table: 'vm',
    hidden: 'vm',
    switch: 'vm',
    jump: 'vm',
    tape: 'vm',
    packed: 'vm',
    unpacked: 'vm',
    stack: 'possible',
    masked: 'possible',
    text: 'possible',
  };
  const all = { table: mine('table'), hidden: mine('table', true), switch: mine('switch'), jump: mine('jump'), ...yes };
  for (const [name, source] of Object.entries(all)) {
    const { once, found } = await verdicts(source);
    assert.equal(found?.verdict, expected[name], name);
    assert.equal(once, 'possible', name);
    assert.ok(found.why.length);
  }
});
test('ordinary code that looks like a VM is not called one', { skip }, async () => {
  const expected = { flattened: 'list', decoder: 'parser', states: 'parser' };
  for (const [name, source] of Object.entries(no))
    assert.equal((await verdicts(source)).found?.verdict, expected[name], name);
});
const LIBRARIES = {
  'pako@1.0.11/node_modules/pako/dist/pako.min.js': (i) =>
    `String(pako.inflate(pako.deflate(new Uint8Array([${[...i, ...i, ...i]}]))).length)`,
  'pako@1.0.11/node_modules/pako/dist/../dist/pako.min.js': (i) =>
    `(function(){var a=[],x=${i[0]},n=[${i}];for(var i=0;i<900;i++){x=(x*n[i%9]+i*7)%251;a.push(i%5?x&15:n[i%9])}return String(pako.inflate(pako.deflate(new Uint8Array(a))).length)})()`, // Random table lookups; was once mistaken for a VM.
  'crypto-js@4.2.0/node_modules/crypto-js/crypto-js.js': (i) => `CryptoJS.SHA256("${i}").toString()`,
  'lodash@4.18.1/node_modules/lodash/lodash.min.js': (i) => `JSON.stringify(_.sortBy([${i}]))`,
  'esprima@4.0.1/node_modules/esprima/dist/esprima.js': (i) =>
    `esprima.parseScript("var a=[${i}];function f(x){return x?a[x]:1}").type`,
};
test(
  'real libraries are not called VMs',
  { skip: skip || (fs.existsSync(library) ? false : 'no libraries here') },
  async () => {
    for (const [file, use] of Object.entries(LIBRARIES)) {
      const code = fs.readFileSync(`${library}/${file}`, 'utf8');
      assert.notEqual((await verdicts((i) => `${code}\n;${use(i)}`)).found?.verdict, 'vm', file);
    }
  },
);
