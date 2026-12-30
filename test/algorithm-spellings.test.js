// A hash is the same hash however a program multiplies and wherever the VM keeps what it multiplies with. And the same
// shape with another number is not that hash.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { withHeld } from '../src/held-values.js';
import { lift } from '../src/lift.js';
import { vmOpener } from '../src/vm-recording.js';
import { run, skip } from './hook.js';
import { folderOf } from './vm-loop.js';

const said = ({ lifted, explained }) => decompile(lifted, explained).algorithms.map((a) => `${a.name} ${a.sure}`);
const recordsOf = async (source) => (await run(source, true, null, ['--steps'])).recording.records;
const compiled = async (code, seen) => {
  const lifted = lift(await recordsOf(compile(code, { seed: 6, merged: true }).source(seen)));
  return said({ lifted, explained: explain(lifted) });
};
// As `c1 vm` opens a script: in these VMs something else can look like the dispatcher at first.
const namesOf = async (t, source) => {
  const dir = folderOf(t);
  const file = path.join(dir, 'vm.js');
  fs.writeFileSync(file, source);
  const vm = await vmOpener({ dir })(file);
  return vm.code(1).algorithms.map((a) => `${a.name} ${a.sure}`);
};

const halves = (x, c) => `((${x} & 65535) * ${c} + ((((${x} >>> 16) * ${c}) & 65535) << 16)) & -1`;
const swapped = (code, pairs) =>
  pairs.reduce((all, [from, to]) => {
    assert.ok(all.includes(from), from);
    return all.replaceAll(from, to);
  }, code);

test('FNV-1a in the VMs of others', { skip }, async (t) => {
  for (const vm of ['virtualizer', 'guard-plain', 'guard-packed', 'confuser-vm-light', 'confuser-vm-middle']) {
    const { script, seen } = caseNamed(`${vm}/fnv`);
    assert.deepEqual(await namesOf(t, script(seen)), ['FNV-1a, 32 bit strong'], vm);
  }
  for (const [vm, ...number] of [
    ['guard-plain', '403]', '405]'],
    ['confuser-vm-light', '*/16777619', '*/16777621'],
  ]) {
    const { script, seen } = caseNamed(`${vm}/fnv`);
    const names = await namesOf(t, swapped(script(seen), [number]));
    assert.ok(!names.some((name) => name.endsWith('strong')), `${vm}: ${names}`);
  }
});

const FNV = programs.fnv1a.code;
const PRODUCT = 'Math.imul(h, 0x01000193)';
test('a product that is written as a sum of shifts, or by halves, is that product', { skip }, async () => {
  assert.ok(FNV.includes(PRODUCT), FNV);
  const shapes = [
    (c) => `(h * ${c & 0xffff} + (h << 24)) >>> 0`,
    (c) => `(h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)${c === 0x1000193 ? '' : ' + (h << 2)'}) >>> 0`,
    (c) => halves('h', c),
  ];
  for (const shape of shapes) {
    const [right, other] = [0x1000193, 0x1000197].map((c) => compiled(FNV.replace(PRODUCT, shape(c)), ['hello']));
    assert.deepEqual(await right, ['FNV-1a, 32 bit strong'], shape(0x1000193));
    assert.ok(!(await other).some((name) => name.endsWith('strong')), shape(0x1000197));
  }
});

test('MurmurHash3 without Math.imul, as most copies in JavaScript write it', { skip }, async () => {
  const { code, seen } = programs.murmur3;
  const pairs = [
    ['Math.imul(k, 0xcc9e2d51)', halves('k', 0xcc9e2d51)],
    ['Math.imul(k, 0x1b873593)', halves('k', 0x1b873593)],
    ['(Math.imul(h, 5) + 0xe6546b64) | 0', '((((h << 2) + h) & 65535) + 0x6b64) + ((((((h << 2) + h) >>> 16) + 0xe654) & 65535) << 16)'], // prettier-ignore
    ['Math.imul(h, 0x85ebca6b)', halves('h', 0x85ebca6b)],
    ['Math.imul(h, 0xc2b2ae35)', halves('h', 0xc2b2ae35)],
  ];
  const both = ['MurmurHash3, 32 bit strong', 'MurmurHash3, final mix strong'];
  assert.deepEqual((await compiled(swapped(code, pairs), seen)).toSorted(), both);
  const other = swapped(code, pairs).replaceAll('0xe654)', '0xe655)').replaceAll(String(0xc2b2ae35), '3266489911');
  const found = await compiled(other, seen);
  assert.ok(found.length && !found.some((name) => name.endsWith('strong')), String(found));
});

// Straight from formulas: registers and ways that meet.
const R = (n) => ['cell', ['var', 'r'], ['num', n]];
const put = (n, f, pc = n) => ({ to: R(n), f, pc });
test('what a register holds is known only if every way brings the same', () => {
  const block = (id, body, end) => ({ id, pc: Number(id), body, end });
  const program = (other) => [
    block('0', [put(1, ['var', 'x'])], { test: ['var', 'y'], yes: { go: '1' }, no: { go: '2' } }),
    block('1', [put(2, ['num', 24])], { go: '3' }),
    block('2', [put(2, ['num', other])], { go: '3' }),
    block('3', [put(3, ['<<', R(1), R(2)]), put(4, ['+', ['*', R(1), ['num', 403]], R(3)])], { returns: R(4) }),
  ];
  const sum = (other) => withHeld(program(other)).blocks[3].body[1].f;
  assert.deepEqual([sum(24)[0], sum(24)[2]], ['*', ['num', 0x1000193]]);
  assert.equal(sum(8)[0], '+');
  // Around a loop: what the first block begins with is not what the loop left.
  const loop = [
    block('0', [put(1, ['num', 5])], { go: '1' }),
    block('1', [put(2, ['+', R(1), ['num', 1]]), put(1, R(2))], { test: R(1), yes: { go: '1' }, no: { returns: R(1) } }), // prettier-ignore
  ];
  assert.deepEqual(withHeld(loop).blocks[1].body[0].f, ['+', R(1), ['num', 1]]);
});
