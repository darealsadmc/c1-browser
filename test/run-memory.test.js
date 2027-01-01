// A script that asks for all memory gets what the V8 test program may have, and the answer says it.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { resultOf, runFile } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const GREEDY = {
  'one buffer': (n) => `new Uint8Array(${n}).fill(1).length + ''`,
  'many buffers': (n) => `const all = []; for (let i = 0; i < ${n / 1e6}; i++) all.push(new ArrayBuffer(1e6)); 'made'`,
  'a list that grows': (n) => `const all = []; for (let i = 0; i < ${n / 8}; i++) all.push(i + 0.5); 'made'`,
  'many texts': (n) =>
    `const all = []; for (let i = 0; i < ${n / 1e5}; i++) all.push(('x' + i).repeat(5e4).split('')); 'made'`,
};
const JSON_OF = (code) => `JSON.stringify((() => { ${code.replace(/([^;]+)$/, ' return $1')} })())`;
const limited = { megabytes: 300 };

for (const [name, code] of Object.entries(GREEDY)) {
  test(`${name}: over the limit there is no answer, and why`, { skip }, async () => {
    const how = {};
    assert.equal(await resultOf(JSON_OF(code(600e6)), how, limited), null);
    assert.equal(how.why, 'memory');
  });
  test(`${name}: below it there is one`, { skip }, async () => {
    const how = {};
    assert.equal(typeof (await resultOf(JSON_OF(code(8e6)), how, limited)), 'string');
    assert.equal(how.why, undefined);
  });
}

test('an error that has nothing to do with memory is not blamed on it', { skip }, async () => {
  const how = {};
  assert.equal(await resultOf('throw new RangeError("Array buffer allocation failed")', how, limited), null);
  assert.equal(how.why, 'failed');
});

const LEAST = '512'; // Megabytes, the least that a trace gives the program
function withLittle(t) {
  const was = process.env.C1_MEGABYTES;
  process.env.C1_MEGABYTES = LEAST;
  t.after(() => (process.env.C1_MEGABYTES = was));
}
test('a trace that ended for lack of memory says so', { skip }, async (t) => {
  withLittle(t);
  // Its steps up to there are kept, if there are any.
  const { notes } = await traceOf(GREEDY['a list that grows'](900e6));
  assert.match(notes.join(), /was refused memory, .*more than the 512 MB/);
  await assert.rejects(traceOf(GREEDY['many texts'](900e6)), /ended early: it asked for more than the 512 MB/);
});
test('a script that goes on without the memory has a trace that says so', { skip }, async (t) => {
  withLittle(t);
  const caught = await traceOf('let s = 0; try { s = new ArrayBuffer(9e8).byteLength } catch { s = 1 } s');
  assert.match(caught.notes.join(), /was refused memory, .*more than the 512 MB/);
  const thrown = await traceOf('let s = new ArrayBuffer(9e8).byteLength; s');
  assert.match(thrown.notes.join(), /was refused memory.*,The script threw an error/);
  const small = await traceOf('let s = new ArrayBuffer(9e3).byteLength; s');
  assert.deepEqual(small.notes, []);
});

test('the program ends with C1 when nobody waits for it any more', { skip }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-endless-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const script = path.join(folder, 'script.js');
  fs.writeFileSync(script, 'for (;;);');
  await assert.rejects(runFile(script, { timeout: 1500 }), { killed: true });
  const query = `@(Get-CimInstance Win32_Process -Filter "Name='run.exe' or Name='limited.exe'" | Where-Object CommandLine -like '*${path.basename(folder)}*').Count`;
  const { stdout } = await promisify(execFile)('powershell', ['-NoProfile', '-Command', query]);
  assert.equal(stdout.trim(), '0');
});
