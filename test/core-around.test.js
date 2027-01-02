// Whether the code around a VM sent what the VM gave it: core/src/taint/around.rs, and vm.rs beside it. Symbol.for()
// stands for a way out. What each script sends is known from its text.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { programOf, skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { NUMBER, otherOf, sendingOf, vm } from './sending-programs.js';
import { browserVms, page } from '../bench/browser-vms.js';
import { compile } from '../bench/compile.js';
import { wholeQuestion } from '../src/core.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';

const skip = noHook || noCore;

const COUNT = Number(process.env.C1_COUNT ?? 4);

/** What it says of a script: { sent, kept, ended } */
async function around(script, stops) {
  const [records] = await traceOf(script);
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-around-'));
  try {
    const [question, steps, lines] = ['question', 'steps', 'lines'].map((name) => path.join(folder, name));
    writeFileSync(question, wholeQuestion(records));
    writeFileSync(steps, stepsOf(records));
    writeFileSync(lines, JSON.stringify({ question, steps, sends: ['Symbol.for'], stops }));
    return JSON.parse(execFileSync(programOf('c1-compare'), ['around', lines], { encoding: 'utf8' }));
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const at = (...path) => ({ to: 'Symbol.for', argument: 0, path, isSure: true });
const SENT = [at()];
test('what the code around it sends', { skip }, async () => {
  const given = `const got = ${vm(NUMBER)};`;
  const all = [
    ['what the VM hands out itself', vm(NUMBER.replace('return h', "Symbol.for('v' + h); return 0")), []],
    ['two fields of one object', `${given} Symbol.for({ a: got, b: 1, c: [got] });`, [at('a'), at('c', '0')]],
    ['the same place twice', `${given} for (const c of 'ab') Symbol.for(c + got);`, SENT],
    ['two things, and one is from the VM', `${given} Symbol.for('a' + Date.now()); Symbol.for('b' + got);`, SENT],
    ['before the VM ran', `Symbol.for('a' + Date.now()); ${given} got;`, []],
    ['perhaps', `${given} Symbol.for(JSON.parse('{"a":1,"b":' + got + '}').a);`, [{ ...at(), isSure: false }]],
  ];
  for (let seed = 4; seed < 4 + COUNT; seed++) {
    for (const [name, source] of Object.entries(sendingOf(seed))) all.push([`${name}, ${seed}`, source, SENT]);
    for (const [name, source] of Object.entries(otherOf(seed))) all.push([`${name}, ${seed}`, source, []]);
  }
  for (const [name, source, sent] of all) assert.deepEqual(await around(source), { sent, kept: [] }, name);
});

test('a walk that was stopped says so', { skip }, async () => {
  const found = await around(sendingOf()['a number'], true);
  assert.deepEqual(found, { sent: [], kept: [], ended: 'it was stopped' });
});

// VMs that read the browser, and code around them that sends what they gave or drops it
const WAYS = {
  'in JSON': ['Symbol.for(JSON.stringify({ t: got, n: 1 }));', SENT],
  'in an object': ['Symbol.for({ t: got, n: [navigator.userAgent, got] });', [at('t'), at('n', '1')]],
  nowhere: ["Symbol.for(navigator.userAgent + 'nothing of it');", []],
};
test('programs that read the browser', { skip }, async () => {
  for (const [name, { code, args = [7] }] of Object.entries(browserVms)) {
    const source = compile(code, { seed: 3 }).source(args);
    for (const [way, [does, sent]] of Object.entries(WAYS)) {
      const script = `${page}const got = (0, eval)(${JSON.stringify(source)}); ${does}`;
      assert.deepEqual(await around(script), { sent, kept: [] }, `${name}, ${way}`);
    }
  }
});
