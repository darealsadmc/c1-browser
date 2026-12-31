import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { referenceTrace, stage2Input } from '../bench/vm.js';
import { check, findDispatch, guestSteps, opcodeTable } from '../src/recover.js';

const RIG = path.join(import.meta.dirname, '../bench/trace.js'),
  inputs = ['fr|1798484265288|0.123|41.5', 'en-US|99|x'].map((s) => [...Buffer.from(s)]);
const record = async (o) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, ['--expose-internals', RIG, JSON.stringify({ ...o, inputs })], {
        maxBuffer: 1 << 28,
      })
    ).stdout,
  );
// The right explanation for each opcode that runs. SUBI never runs, and HALT leaves no trace of its own.
const RIGHT = {
  LOADK: 'imm32@1',
  LEN: 'in0',
  INPUT: 'in1',
  XOR: 'xor(in0, in1)',
  MUL: 'mul(in0, in1)',
  ROTL: 'rotl(in0, imm8@1)',
  ADD: 'add(in0, in1)',
  LT: 'lt(in0, in1)',
  JNZ: 'jump to imm16@1 if in0',
  OUT: 'calls push',
  UNLOCK: 'rewrites its own code: xor imm8@4',
  SHR: 'shr(in0, imm8@2)',
};

for (const [seed, hideFetch] of [
  [1, false],
  [1, true],
  [77, true],
  [4096, false],
])
  test(`recovers the VM from its trace alone: seed ${seed}, ${hideFetch ? 'hidden' : 'plain'} fetch`, async () => {
    const { truth, runs } = await record({ seed, hideFetch }),
      [tag] = findDispatch(runs[0]),
      [seen, unseen] = runs.map((r) => guestSteps(r, tag));
    const one = referenceTrace(truth.stages[0], truth, inputs[0]),
      two = referenceTrace(truth.stages[1], truth, stage2Input(one.out));
    assert.deepEqual(
      seen.map((s) => [s.pc, truth.opcodes[s.op]]),
      [...one.steps, ...two.steps].map((s) => [s.pc, s.op]),
    );
    assert.equal(seen.find((s) => s.fresh).pc, truth.stages[1].fresh[0]);
    const table = opcodeTable(seen),
      got = Object.fromEntries([...table].map(([op, t]) => [truth.opcodes[op], t.meanings.map((m) => m.text)]));
    for (const [op, text] of Object.entries(RIGHT)) assert.ok(got[op].includes(text), `${op}: ${got[op]}`);
    assert.deepEqual(got.HALT, []);
    assert.ok(!('SUBI' in got));
    assert.deepEqual(
      Object.keys(RIGHT)
        .filter((op) => got[op].length > 1)
        .sort(),
      ['LEN', 'LOADK', 'LT'],
    );
    assert.equal(check(table, unseen).refuted, 0);
  });
