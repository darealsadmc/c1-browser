// The check "is it a VM" on lifted steps, which also knows programs that are kept in a text.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { no, yes } from '../bench/lookalikes.js';
import { programs } from '../bench/programs.js';
import { generate } from '../bench/vm.js';
import { unrunVm } from './analysis.js';
import { run, skip } from './hook.js';

const INPUTS = [[9, 14, 3, 27, 8, 1, 30, 22, 5], [12, 7, 33, 2, 19, 40, 6, 11, 28]]; // prettier-ignore
const LIBRARIES = process.env.C1_LIBRARIES ?? 'C:/src/c1/src/brave/node_modules/.pnpm';
const noLibraries = !fs.existsSync(LIBRARIES) && 'the packages of Brave are not here, C1_LIBRARIES names them';

// The verdict for each of the three places that look most like a dispatcher.
async function verdicts(source) {
  const [a, b] = await Promise.all(INPUTS.map((i) => run(source(i), true, null, ['--steps'])));
  const out = [];
  for (let which = 1; which <= 3; which++) {
    const vm = await unrunVm(a.recording.records, which).catch((e) => {
      // A place without one whole instruction is no VM either.
      if (!/no instruction could be cut out/.test(e.message)) throw e;
    });
    if (vm?.isNone) break;
    if (!vm) continue;
    assert.notEqual(vm.isVm().verdict, 'vm', 'one recording is never enough');
    out.push(vm.isVm(b.recording.records).verdict);
  }
  return out;
}
const mine = (dispatch, hideFetch) => (i) =>
  `${generate({ seed: 5, dispatch, hideFetch, worker: false }).script};solve([${i}])`;

test('VMs are recognised, also when the program is a text', { skip }, async () => {
  const inText = (i) => compile(programs.sort.code, { inText: true, merged: true }).source([i]);
  const all = { table: mine('table'), hidden: mine('table', true), switch: mine('switch'), jump: mine('jump'), inText };
  for (const [name, source] of Object.entries(all)) assert.equal((await verdicts(source))[0], 'vm', name);
  // Some are too short to show a choice between two paths.
  const short = new Set(['stack', 'masked', 'text']);
  for (const [name, source] of Object.entries(yes))
    assert.equal((await verdicts(source))[0], short.has(name) ? 'possible' : 'vm', name);
});

test('code that only looks like a VM is not called one', { skip }, async () => {
  for (const [name, source] of Object.entries(no)) {
    const found = await verdicts(source);
    assert.ok(!found.includes('vm'), `${name}: ${found}`);
  }
});

test('real libraries are not called VMs', { skip: skip || noLibraries }, async () => {
  const uses = {
    'pako@1.0.11/node_modules/pako/dist/pako.min.js': (i) =>
      `String(pako.inflate(pako.deflate(new Uint8Array([${[...i, ...i, ...i]}]))).length)`,
    'crypto-js@4.2.0/node_modules/crypto-js/crypto-js.js': (i) => `CryptoJS.SHA256("${i}").toString()`,
    'esprima@4.0.1/node_modules/esprima/dist/esprima.js': (i) => `esprima.parseScript("var a=[${i}];f(a)").type`,
  };
  for (const [file, use] of Object.entries(uses)) {
    const code = fs.readFileSync(`${LIBRARIES}/${file}`, 'utf8');
    const found = await verdicts((i) => `${code}\n;${use(i)}`);
    assert.ok(!found.includes('vm'), `${file}: ${found}`);
  }
});

// Found by the verifier: 982 characters are lifted, 1,032 are not, and no program worth hiding is that short.
test('a VM whose program is a text of more than 1,024 characters', { skip }, async () => {
  const lines = Array.from({ length: 44 }, (_, k) => `x = (x * 3 + a + ${k}) | 0;`).join(' ');
  const code = `function f(a) { let x = 1; for (let i = 0; i < 4; i++) { ${lines} } return x; }`;
  const [asList, asText] = await Promise.all(
    [false, true].map((inText) => run(compile(code, { inText }).source([5]), true, null, ['--steps'])),
  );
  const [inList, inText] = await Promise.all([asList, asText].map(({ recording }) => unrunVm(recording.records)));
  assert.ok(inList.about.score.steps > 1000);
  assert.equal(inText.about.score.steps, inList.about.score.steps);
});
