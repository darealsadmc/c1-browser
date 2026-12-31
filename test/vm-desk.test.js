// What the VM view is told, against a VM whose registers are known at every step.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { caseNamed } from '../bench/benchmark/cases.js';
import { MAGIC, recordBytes } from '../src/record-writer.js';
import { readRecording } from '../src/recording.js';
import { VmDesk } from '../src/vm-desk.js';
import { skip as noCore } from './core.js';
import { skip } from './hook.js';
import { Site } from './shop.js';
import { LOOP, folderOf, traceFile } from './vm-loop.js';
import { PROGRAMS, vm } from './window-vm.js';

const PIECE = 1000; // Smaller than a record, so that the pieces have to be put together
const deskOf = (file, tell, stops) => {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const piece = Math.max(PIECE, bytes.length >> 6);
  return new VmDesk(
    async (question) => {
      const [what, , at] = question.split('/');
      if (what === 'state') return { parts: [{ number: 1, size: bytes.length }] };
      return bytes.slice(Number(at), Number(at) + piece).buffer;
    },
    tell,
    stops,
  );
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
  const script = crypto.createHash('sha256').update(LOOP).digest('hex');
  assert.deepEqual(meta.interpreter, { script, start: LOOP.indexOf('(function') + '(function'.length });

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

test('the program comes with what it takes for granted', { skip }, async (t) => {
  const desk = deskOf(await traceFile(t, vm(PROGRAMS['called twice'], [48, 18])));
  await desk.open();
  const { granted } = desk.program({ run: 1 });
  assert.match(granted[0].text, /^an address to go back to left alone in /);
  assert.ok(
    granted.every((r) => !/so it was each time/.test(r.text)),
    'the table says it once',
  );
  const plain = deskOf(await traceFile(t, LOOP));
  await plain.open();
  assert.deepEqual(plain.program({ run: 1 }).granted, []);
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

  // Every slot at once, over a part of the steps: nothing that was only read, and nothing twice.
  const every = desk.cells({ slot: '*', run: 1, wide: 10, from: 5, to: 15 });
  const names = every.rows.map((c) => c.name);
  assert.ok(names.includes('registers[1]') && names.includes('position'), names.join());
  assert.equal(new Set(names).size, names.length);
  assert.ok(every.rows.every((c) => c.writes > 0));
  assert.deepEqual(every.rows.find((c) => c.name === 'registers[2]').parts, [0, 3, 6], 'steps 5, 8 and 11');
  assert.deepEqual([every.from, every.to, every.all], [5, 15, names.length]);
});

test('every register and the position of VMs that others wrote', { skip }, async (t) => {
  for (const [name, list] of [
    ['virtualizer/branch', 'registers'],
    ['confuser-vm-light/gcd', 'memory'],
  ]) {
    const { script, seen } = caseNamed(name);
    const desk = deskOf(await traceFile(t, script(seen)));
    const { roles, steps } = await desk.open();
    // The position is kept in a list there, so it is one of its entries.
    const { slot } = roles.find((r) => r.role === 'position');
    const { rows } = desk.cells({ slot, run: 1, wide: 100 });
    assert.equal(rows.length, 1, `${name}: ${slot}`);
    // A function of the program has its own frame, with its position in another entry.
    assert.ok(rows[0].writes > steps / 3, `${name}: written ${rows[0].writes} times in ${steps} steps`);
    const every = desk.cells({ slot: '*', run: 1, wide: 100 }).rows;
    assert.equal(every.filter((r) => r.slot === rows[0].slot).length, 1);
    // Each entry that a step wrote has its line, with a mark at that step.
    const wrote = new Map();
    for (let n = 0; n < steps; n++)
      for (const { slot: at, name: called } of desk.moment({ n }).wrote)
        if (called.startsWith(`${list}[`)) wrote.set(at, [...(wrote.get(at) ?? []), Math.floor((n * 100) / steps)]);
    assert.ok(wrote.size > 5, `${name}: ${wrote.size} entries`);
    for (const [at, parts] of wrote) {
      const row = every.find((r) => r.slot === at);
      assert.ok(row && parts.every((x) => row.parts.includes(x)), `${name}: ${at}`);
    }
  }
});

test('each opcode with its ways, and that nobody checked the program', { skip }, async (t) => {
  const desk = deskOf(await traceFile(t, LOOP));
  const { reading } = await desk.open();
  assert.equal(reading.state, 'open');
  const by = noCore ? 'JavaScript, because there is no c1-core.wasm' : 'Rust';
  assert.deepEqual(reading.searched, { decoders: by, dispatcher: by });
  assert.ok(reading.why.length > 0);
  assert.deepEqual([reading.candidates[0].times, reading.candidates[0].opcodes], [15, 5]);

  const { rows } = desk.opcodes({ run: 1 });
  const counts = Object.fromEntries(rows.map((r) => [r.opcode, r.count]));
  assert.deepEqual(counts, { 1: 2, 2: 4, 3: 4, 4: 4, 5: 1 });
  // The jump goes back three times and on once, so its handler has two ways.
  assert.equal(rows.find((r) => r.opcode === '4').ways.length, 2);
});

// The trace of LOOP with one step that read opcode 3 while the handler of 2 ran. Then 3 does two different things for
// the same operands, which no formula can say, whatever C1 learns. Small numbers take one byte, twice their value.
async function spoiled(t) {
  const { records } = readRecording(fs.readFileSync(await traceFile(t, LOOP)));
  const at = records.findLastIndex((r) => r.kind === 'Steps');
  const { value: steps } = records[at].fields;
  for (let k = 0; k < steps.length; k++) {
    if (steps[k] !== 2 * 2) continue;
    const value = Buffer.from(steps);
    value[k] = 2 * 3;
    const all = records.with(at, { ...records[at], fields: { ...records[at].fields, value } });
    const file = path.join(folderOf(t), 'spoiled.c1rec');
    fs.writeFileSync(file, Buffer.concat([MAGIC, ...all.map(recordBytes)]));
    const desk = deskOf(file);
    // At most other places the trace cannot be read any more.
    const opened = await desk.open().catch(() => null);
    const count = (opcode) => desk.opcodes({ run: 1 }).rows.find((r) => r.opcode === opcode)?.count;
    if (opened && count('2') === 3 && count('3') === 5) return { desk, opened };
  }
  throw new Error('No byte of the trace is an opcode');
}

test('an opcode nothing explains comes first, with what its steps read and wrote', { skip }, async (t) => {
  const { desk, opened } = await spoiled(t);
  assert.deepEqual([opened.opcodes, opened.explained], [5, 4]);
  const [first, ...others] = desk.opcodes({ run: 1 }).rows;
  assert.deepEqual([first.opcode, first.explained, first.seen.length > 0], ['3', false, true]);
  for (const step of first.seen) assert.match(step, /^at \d+: read .+; wrote .+; -> /);
  assert.ok(others.every((r) => r.explained && !r.seen));

  const { rows, read, opcodesRead } = desk.program({ run: 1 });
  const open = rows.filter((r) => !r.isRead);
  assert.ok(open.length > 0 && open.every((r) => r.does.startsWith('not explained')));
  assert.deepEqual([read, opcodesRead], [rows.length - open.length, 4]);
});

test('js-vm-guard is read whole, although its instructions are lists', { skip }, async (t) => {
  const sample = new URL('../bench/others/js-vm-guard/fnv.plain.js', import.meta.url);
  const desk = deskOf(await traceFile(t, `globalThis.INPUT = ["hello"];\n${fs.readFileSync(sample, 'utf8')}`));
  const { opcodes, explained } = await desk.open();
  const { rows, read, opcodesRead, code, leftOut } = desk.program({ run: 1 });
  assert.deepEqual([opcodes, explained, opcodesRead], [18, 18, 18]);
  assert.deepEqual([rows.length, read], [57, 57]);
  // The line that only counts the checks leads to the list of them.
  const [said, ...more] = code.filter((l) => l.about === 'leftOut');
  assert.equal(more.length, 0);
  assert.match(said.text, new RegExp(`left out: ${leftOut.length} checks`));
  const known = new Set(rows.map((r) => r.pc));
  assert.ok(leftOut.every((c) => c.text && c.pcs.length > 0 && c.pcs.every((pc) => known.has(pc))));
});

test('a line of the code knows every instruction it was made of', { skip }, async (t) => {
  const desk = deskOf(await traceFile(t, LOOP));
  await desk.open();
  const { code, rows } = desk.program({ run: 1 });
  const of = (text) => code.find((l) => l.text.includes(text)).pcs;
  assert.deepEqual([of('r2 += r1'), of('r1 -= 1')], [[6], [9]]);
  const known = new Set(rows.map((r) => r.pc));
  assert.ok(code.every((l) => (l.pcs ?? []).every((pc) => known.has(pc))));
  assert.ok(
    code.filter((l) => /while|return /.test(l.text)).every((l) => l.pcs.length > 0),
    'conditions and results',
  );
});

test('a recording without steps has no threads, and what is asked before a VM is open fails', async (t) => {
  const file = path.join(folderOf(t), 'a.c1rec');
  fs.writeFileSync(file, new Site().end());
  const desk = deskOf(file);
  assert.deepEqual(await desk.threads(), []);
  assert.throws(() => desk.moment({ n: 0 }), /No VM is open/);
});

test('a reading that was stopped is shown as a part, and read again it is whole', { skip }, async (t) => {
  const code =
    'function f(n) { const list = []; for (let i = 0; i < n; i++) list[i] = i * 7 % 13; return list[n - 1]; }';
  let [stops, now, isLeft] = [0, {}, false];
  const tell = (told) => (now = told);
  const isThere = () => now.stage.startsWith('lift, pass 2') && now.done > now.all * 0.3;
  const file = await traceFile(t, compile(code, { seed: 3 }).source([2500]));
  const desk = deskOf(file, tell, () => (stops ||= Number(!isLeft && isThere())));
  const part = await desk.open();
  assert.equal(part.isStopped, true);
  assert.match(part.reading.why[0], /Stopped at step \d+ of the trace/);
  assert.ok(desk.program({ run: 1 }).rows.length, 'its program is there');
  [stops, isLeft] = [0, true];
  const whole = await desk.open();
  assert.equal(whole.isStopped, false);
  assert.ok(whole.steps > part.steps, `${whole.steps} and ${part.steps} steps`);
  assert.doesNotMatch(JSON.stringify(whole.reading), /Stopped/);
});
