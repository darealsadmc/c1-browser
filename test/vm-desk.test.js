// What the VM view is told, against a VM whose registers are known at every step.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { VmDesk } from '../src/vm-desk.js';
import { skip } from './hook.js';
import { Site } from './shop.js';
import { LOOP, folderOf, traceFile } from './vm-loop.js';

const PIECE = 1000; // Smaller than a record, so that the pieces have to be put together
const deskOf = (file, tell) => {
  const bytes = new Uint8Array(fs.readFileSync(file));
  return new VmDesk(async (question) => {
    const [what, , at] = question.split('/');
    if (what === 'state') return { parts: [{ number: 1, size: bytes.length }] };
    return bytes.slice(Number(at), Number(at) + PIECE).buffer;
  }, tell);
};

test('a step has its address, its values, and the steps before and after it at the same place', { skip }, async (t) => {
  const told = [];
  const desk = deskOf(await traceFile(t, LOOP), (stage) => told.push(stage));
  assert.equal((await desk.threads()).length, 1);
  assert.equal(told.at(-1).done, told.at(-1).all);
  const meta = await desk.open();
  // Two to begin with, three in each of four rounds, and the last one.
  assert.equal(meta.steps, 15);
  assert.deepEqual(meta.runs, [{ run: 1, parent: null, steps: 15, first: 0 }]);
  assert.equal(meta.explained, meta.opcodes);

  // The addition of the second round: 4 is there already, 3 comes to it.
  const { address, before, after, values } = desk.moment({ n: 5 });
  assert.deepEqual([address, before, after], [6, 2, 8]);
  const { cells } = values.find((v) => v.role === 'registers');
  assert.deepEqual(Object.fromEntries(cells.map((c) => [c.key, c.value])), { 1: '3', 2: '4' });
  const { changes } = desk.moment({ n: 5, against: 2 });
  assert.deepEqual(
    changes.map((c) => `${c.name} ${c.before} ${c.after}`),
    ['registers[1] 4 3', 'registers[2] 0 4'],
  );
  assert.equal(desk.next({ address: 6, n: 5 }).n, 8);
  assert.equal(desk.next({ address: 6, n: 11 }).n, 2, 'from the beginning again');
  assert.deepEqual([desk.moment({ n: 14 }).before, desk.moment({ n: 14 }).after], [-1, -1]);
});

test('the program, the course of the address, and when each register was written', { skip }, async (t) => {
  const desk = deskOf(await traceFile(t, LOOP));
  await desk.open();
  const { rows, code, ...counts } = desk.program({ run: 1 });
  assert.deepEqual([counts.read, counts.opcodesRead, counts.opcodes], [6, 5, 5], 'nothing is open');
  assert.deepEqual(
    rows.map((r) => [r.pc, r.count]),
    [[0, 1], [3, 1], [6, 4], [9, 4], [12, 4], [15, 1]], // prettier-ignore
  );
  assert.match(code.map((l) => l.text).join('\n'), /while|do/);

  // Six addresses, one column for each step: 0 1, then 2 3 4 four times, then 5.
  const { size, low, high } = desk.course({ wide: 1000 });
  assert.equal(size, 6);
  assert.deepEqual([...low], [0, 1, 2, 3, 4, 2, 3, 4, 2, 3, 4, 2, 3, 4, 5]);
  assert.deepEqual(high, low);
  const folded = desk.course({ wide: 5 });
  assert.deepEqual([[...folded.low], [...folded.high]], [[0, 2, 2, 2, 3], [2, 4, 4, 4, 5]]); // prettier-ignore

  const cells = desk.cells({ slot: 'registers', run: 1, wide: 15 }).rows;
  const sum = cells.find((c) => c.name === 'registers[2]');
  assert.deepEqual([sum.writes, sum.begin, sum.end, sum.value], [5, 1, 11, '10']);
  assert.deepEqual(sum.parts, [1, 2, 5, 8, 11]);
});

test('each opcode with its ways, and that nobody checked the program', { skip }, async (t) => {
  const desk = deskOf(await traceFile(t, LOOP));
  const { reading } = await desk.open();
  assert.equal(reading.state, 'open');
  assert.ok(reading.why.length > 0);
  assert.deepEqual([reading.candidates[0].times, reading.candidates[0].opcodes], [15, 5]);

  const { rows } = desk.opcodes({ run: 1 });
  const counts = Object.fromEntries(rows.map((r) => [r.opcode, r.count]));
  assert.deepEqual(counts, { 1: 2, 2: 4, 3: 4, 4: 4, 5: 1 });
  // The jump goes back three times and on once, so its handler has two ways.
  assert.equal(rows.find((r) => r.opcode === '4').ways.length, 2);
});

test('an opcode nothing explains comes first, with what its steps read and wrote', { skip }, async (t) => {
  const sample = new URL('../bench/others/js-vm-guard/fnv.plain.js', import.meta.url);
  const desk = deskOf(await traceFile(t, `globalThis.INPUT = ["hello"];\n${fs.readFileSync(sample, 'utf8')}`));
  const { opcodes, explained } = await desk.open();
  const { rows } = desk.opcodes({ run: 1 });
  assert.equal(rows.length, opcodes);
  const program = desk.program({ run: 1 });
  const isOpen = (r) => r.does.includes('op0[1]');
  assert.ok(program.rows.some(isOpen), 'its instructions are lists, and what is in them is not worked out');
  assert.ok(program.rows.filter(isOpen).every((r) => !r.isRead && r.open.includes('op0[1]')));
  assert.ok(program.read < program.rows.length && program.opcodesRead < explained);
  const unknown = rows.slice(0, opcodes - explained);
  assert.ok(unknown.length > 0, 'the sample has some');
  for (const { explained: isKnown, seen } of unknown) {
    assert.equal(isKnown, false);
    assert.match(seen[0], /^at \d+: read .+; wrote .+; -> /);
  }
  assert.ok(rows.slice(unknown.length).every((r) => r.explained && !r.seen));
});

test('a recording without steps has no threads, and what is asked before a VM is open fails', async (t) => {
  const file = path.join(folderOf(t), 'a.c1rec');
  fs.writeFileSync(file, new Site().end());
  const desk = deskOf(file);
  assert.deepEqual(await desk.threads(), []);
  assert.throws(() => desk.moment({ n: 0 }), /No VM is open/);
});
