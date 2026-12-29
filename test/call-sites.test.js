// Which places look like the dispatcher of a VM by what they do.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decoys } from '../bench/decoys.js';
import { no } from '../bench/lookalikes.js';
import { PROGRAMS } from '../bench/ordinary.js';
import { callSites, knownFrom } from '../src/call-sites.js';
import { stepsOf } from '../src/shadow.js';
import { StepCheck } from '../src/step-check.js';
import { traceOf } from '../src/step-traces.js';
import { vmOpener } from '../src/vm-recording.js';
import { skip } from './hook.js';

const sitesOf = async (source) => callSites((await traceOf(source))[0]);
const looksLikeOne = (sites) => sites.filter((s) => s.position);

// Opcodes of 5 bits and operands of 7, read bit by bit across the borders of the bytes. The position is register 39 of
// the VM, and the handlers lie in registers as well, behind a getter that a table picks. No number is read from a list
// and then picks a function, so formulas do not see a dispatcher here.
const [SET, ADD, MUL, LESS, IF, MOVE, INPUT, XOR, END] = [3, 9, 14, 17, 20, 22, 25, 28, 30];
// prettier-ignore
const CODE = [
  [SET, 1, 1], [SET, 2, 0], [SET, 5, 31], [SET, 6, 1], [SET, 7, 9],
  [INPUT, 3, 2], [XOR, 1, 3], [MUL, 1, 5], [MOVE, 4, 1], [XOR, 1, 7], [ADD, 2, 6], [LESS, 4, 2, 7], [IF, 4, 95],
  [ADD, 1, 7], [END, 1],
];
const bitsOf = (n, size) => Array.from({ length: size }, (_, k) => (n >> (size - 1 - k)) & 1);
const packed = (code) => {
  const instruction = ([opcode, ...operands]) => [...bitsOf(opcode, 5), ...operands.flatMap((o) => bitsOf(o, 7))];
  const bits = code.flatMap(instruction);
  return Array.from({ length: Math.ceil(bits.length / 8) }, (_, k) =>
    parseInt(bits.slice(k * 8, k * 8 + 8).join('').padEnd(8, '0'), 2)); // prettier-ignore
};
const HIDDEN = `(function (d) {
  const bytes = [${packed(CODE)}];
  const GETTERS = [(vm, n) => vm.own[n], (vm, n) => vm.shared[n]];
  const get = (vm, n) => GETTERS[n in vm.shared ? 1 : 0](vm, n);
  const read = (vm, size) => {
    let at = get(vm, 39), out = 0;
    while (size--) { out = out << 1 | bytes[at >> 3] >> 7 - (at & 7) & 1; at++; }
    vm.own[39] = at;
    return out;
  };
  const two = (what) => (vm) => { const a = read(vm, 7), b = read(vm, 7); vm.own[a] = what(vm.own[a], vm.own[b]); };
  const vm = { own: { 39: 0 }, shared: {
    ${SET}: (vm) => { const a = read(vm, 7); vm.own[a] = read(vm, 7); },
    ${ADD}: two((x, y) => x + y | 0), ${MUL}: two((x, y) => Math.imul(x, y)), ${XOR}: two((x, y) => x ^ y),
    ${MOVE}: two((x, y) => y),
    ${LESS}: (vm) => { const a = read(vm, 7), b = read(vm, 7); vm.own[a] = vm.own[b] < vm.own[read(vm, 7)]; },
    ${IF}: (vm) => { const a = read(vm, 7), to = read(vm, 7); if (vm.own[a]) vm.own[39] = to; },
    ${INPUT}: (vm) => { const a = read(vm, 7); vm.own[a] = d[vm.own[read(vm, 7)]]; },
    ${END}: (vm) => { vm.out = vm.own[read(vm, 7)]; },
  } };
  let budget = 1000;
  while (budget-- && vm.out === undefined) { const handler = get(vm, read(vm, 5)); handler(vm); }
  return vm.out;
})([3, 7, 1, 9, 4, 12, 5, 8, 2])`;

test('a dispatcher whose opcode is put together from bits', { skip }, async () => {
  const [site, ...more] = looksLikeOne(await sitesOf(HIDDEN));
  assert.ok(site);
  assert.equal(more.length, 0);
  assert.equal(site.targets, 9);
  assert.equal(site.position.wrong, 0);
  assert.equal(site.position.addresses, CODE.length);
  assert.match(site.position.place, /\.39$/);
  const { program } = site;
  assert.deepEqual([program.tried, program.fits, program.unit], [40, 40, 8]);
  assert.ok(program.first >= 0 && program.last < packed(CODE).length);
});

test('one that reads the next opcode at the end of the round before', { skip }, async () => {
  const early = HIDDEN.replace(
    /while \(budget--.*\n/,
    `let handler = get(vm, read(vm, 5));
    while (budget-- && vm.out === undefined) { handler(vm); let size = 5, out = 0, at = get(vm, 39);
      while (size--) { out = out << 1 | bytes[at >> 3] >> 7 - (at & 7) & 1; at++; }
      vm.own[39] = at; handler = get(vm, out); }\n`,
  );
  assert.notEqual(early, HIDDEN);
  const [{ program, position }] = looksLikeOne(await sitesOf(early));
  assert.equal(position.wrong, 0);
  assert.equal(program.unit, 8);
  assert.ok(program.fits >= 36);
});

test('the answer names that place and does not call it proven', { skip }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-sites-'));
  try {
    const file = path.join(folder, 'hidden.js');
    fs.writeFileSync(file, HIDDEN);
    await assert.rejects(vmOpener(null)(file), /Looks like a dispatcher by what it does, not proven: .*79 calls of 9 /);
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
});

// Whether a condition was true or not, the call behind it is the same one. src/step-check.js reads code in pieces, and
// the piece before the call is another one each time.
test('a call that is reached over two ways is one place', { skip }, async () => {
  const [records] = await traceOf(`const add = (x) => x + 1, take = (x) => x - 1;
    let out = 0; for (let k = 0; k < 9; k++) { let f; if (k % 2) f = add; else f = take; out = f(out); } out`);
  const places = new Map();
  const call = (target, given, hasReceiver, frame, offset) => {
    if (target?.what !== 'function') return;
    const { at, number } = frame.program.code;
    assert.match(at.get(offset).name, /^Call/);
    places.set(`${number}:${offset}`, (places.get(`${number}:${offset}`) ?? 0) + 1);
  };
  new StepCheck(records, stepsOf(records), { call }).run().end();
  assert.deepEqual([...places.values()], [9]);
});

const LISTENERS = `const seen = [], list = [];
  for (let n = 0; n < 12; n++) list.push(new Function('seen', 'x', 'seen.push(x + ' + n + ')'));`;
const ORDINARY = {
  'an event list': `${LISTENERS} for (let k = 0; k < 20; k++) for (const f of list) f(seen, k); seen.length`,
  'an event list with a counter': `${LISTENERS}
    for (let k = 0; k < 20; k++) for (let i = 0; i < list.length; i++) list[i](seen, k); seen.length`,
  'events in no order': `${LISTENERS}
    for (let k = 0, x = 7; k < 300; k++) { x = Math.imul(x, 1103515245) + 12345 & 0x7fffffff; list[(x >> 9) % 12](seen, k); }
    seen.length`,
  'callbacks of a list': `const all = [x => x + 1, x => x * 2, x => x - 3, x => x ^ 5, x => x | 1, x => x & 7, x => x % 3];
    let out = Array.from({ length: 30 }, (_, n) => n); for (const f of all) out = out.map(f); out.join()`,
  'a walk through a tree': `const VISIT = { num: (n) => n.v, add: (n) => go(n.a) + go(n.b), mul: (n) => go(n.a) * go(n.b),
      neg: (n) => -go(n.a), sub: (n) => go(n.a) - go(n.b), not: (n) => ~go(n.a) };
    const go = (n) => VISIT[n.kind](n);
    const make = (d) => d ? { kind: ['add', 'mul', 'neg', 'sub', 'not'][d * 7 % 5], a: make(d - 1), b: make(d - 1) } : { kind: 'num', v: 2 };
    go(make(6))`,
};
for (const [name, source] of Object.entries(ORDINARY))
  test(`${name} does not look like a dispatcher`, { skip }, async () => {
    assert.deepEqual(looksLikeOne(await sitesOf(source)), []);
  });

test('nothing of the ordinary code of the benchmark looks like one', { skip }, async () => {
  const input = [3, 7, 1, 9, 4, 12, 5, 8, 2, 30, 11, 6];
  for (const make of [...Object.values(no), ...Object.values(decoys)])
    if (typeof make === 'function') assert.deepEqual(looksLikeOne(await sitesOf(make(input))), []);
  for (const { source, calls } of Object.values(PROGRAMS))
    assert.deepEqual(looksLikeOne(await sitesOf(`${source};${calls.join(';')}`)), []);
});

test('how well the last functions tell the next one', () => {
  assert.equal(knownFrom([1, 2, 1, 2, 1, 2, 1], 1), 1);
  assert.equal(knownFrom([1, 2, 1, 3, 1, 2, 1, 3, 1], 1), 0.75);
  assert.equal(knownFrom([1, 2, 1, 3, 1, 2, 1, 3, 1], 2), 1);
});
