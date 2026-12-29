// The counter of steps against what V8 wrote down and what the lifting reads, and behind a hole.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { behindEval } from '../bench/eval-vm.js';
import { programs } from '../bench/programs.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { countSteps } from '../src/step-count.js';
import { traceOf } from '../src/step-traces.js';
import { vmOpener } from '../src/vm-recording.js';

const HOOK = process.env.C1_HOOK ?? 'C:/src/c1/hook-test-engine';
const options = { skip: !fs.existsSync(path.join(HOOK, 'run.exe')) && 'the V8 test program is not here' };

const inOneThread = (records) => (tell) => records.forEach((r) => tell({ process: 1, stream: 1, ...r }));
const count = (records) => countSteps(inOneThread(records))[0];

const CALLS = `function small(a) { return a * 3 + 1; }
function lost(a) { let h = a; for (let i = 0; i < 40; i++) h = h * 7 + small(i) | 0; return h; }
function loop(n) { let h = 0; for (let i = 0; i < n; i++) h = h * 31 + small(i) | 0; return h; }
let sum = 0;
for (let round = 0; round < 8; round++) { sum += loop(400); sum += lost(round); }
sum;`;

test('without a hole it counts what the lifting reads', options, async () => {
  const scripts = [CALLS, 'let h = 0; for (let i = 0; i < 200000; i++) h = h * 31 + i | 0; h;'];
  for (const script of scripts) {
    const [records] = await traceOf(script);
    const shadow = new Shadow(records, {});
    shadow.run(stepsOf(records));
    const counted = count(records);
    assert.equal(counted.steps, shadow.steps);
    assert.deepEqual([counted.holes, counted.skipped], [0, 0]);
    assert.equal(
      counted.functions.reduce((sum, { steps }) => sum + steps, 0),
      counted.steps,
    );
  }
});

test('a trace that reached its length says so in the lifting and in the count', options, async () => {
  for (const script of [CALLS, 'let h = 0; for (let i = 0; i < 9000; i++) h = h * 31 + i | 0; h;']) {
    const whole = await traceOf(script);
    const cut = await traceOf(script, undefined, 20_000);
    assert.deepEqual(whole.notes, []);
    assert.match(cut.notes.join(), /reached the length .* what ran later is missing/);
    const [all, part] = [count(whole[0]), count(cut[0])];
    assert.deepEqual([all.isCut, part.isCut], [false, true]);
    assert.ok(part.steps > 0 && part.steps < all.steps);
  }
});

test('no program found in a trace that was cut is explained by the cut', options, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-cut-'));
  const file = path.join(folder, 'cut.c1rec');
  try {
    // Only the loader is in the trace, which decodes the text of the VM.
    await traceOf(behindEval(programs.fnv1a.code, { seed: 5 }).source(programs.fnv1a.seen), undefined, 60_000, file);
    await assert.rejects(
      vmOpener({ dir: folder })(file),
      /^Error: the trace reached the length .* In the part that is/,
    );
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
});

test('a function with direct eval does not bring it out of step', options, async () => {
  const { code, seen } = programs.fnv1a;
  const [records] = await traceOf(behindEval(code, { seed: 5 }).source(seen));
  const { holes, functions } = count(records);
  assert.equal(holes, 0);
  assert.ok(new Set(functions.map(({ script }) => script)).size > 5, 'handlers are scripts of their own');
});

test('it goes on behind a function whose code is missing, and says how much it lost', options, async () => {
  const [records] = await traceOf(CALLS);
  const whole = count(records);
  const nameOf = (record) => record.kind === 'FunctionCode' && record.fields.name;
  const part = count(records.filter((record) => nameOf(record) !== 'lost'));
  const [loop, small] = ['loop', 'small'].map((name) => records.find((r) => nameOf(r) === name).fields.object);
  const stepsIn = ({ functions }, number) => functions.find((f) => f.number === number).steps;
  assert.ok(part.holes > 0);
  assert.ok(part.skipped > 0);
  assert.ok(part.steps < whole.steps);
  // Never more than there was, and most of what does not belong to the missing function.
  for (const number of [loop, small]) {
    assert.ok(stepsIn(part, number) <= stepsIn(whole, number));
    assert.ok(stepsIn(part, number) > stepsIn(whole, number) * 0.8);
  }
});

test('bytes that are cut out of the middle cost only what stood around them', options, async () => {
  const [records] = await traceOf(CALLS);
  const whole = count(records);
  const bytes = stepsOf(records);
  const half = bytes.length >> 1;
  const cut = Buffer.concat([bytes.subarray(0, half), bytes.subarray(half + 1000)]);
  const others = records.filter((record) => record.kind !== 'Steps');
  const part = count([...others, { kind: 'Steps', fields: { value: cut } }]);
  assert.ok(part.steps <= whole.steps);
  assert.ok(part.steps > whole.steps * 0.8);
});
