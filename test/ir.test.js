// The schema of the IR belongs to the language and to the build of V8 that is here. docs/IR.md explains it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { bytecodes, isHere } from '../bench/language/build.js';
import { INTRINSICS } from '../src/bytecodes.js';
import { withTable } from '../tools/ir-table.js';

const ROOT = path.join(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const { operations, ends, effects, calm } = JSON.parse(read('schema/ir/operations.json'));
const v8 = JSON.parse(read('schema/ir/v8-bytecodes.json'));
const known = new Set([...Object.keys(operations), ...Object.keys(ends)]);
const skip = !isHere && 'the sources of V8 are not here';

test('every operation says what it takes, gives and does', () => {
  for (const [name, one] of Object.entries(operations)) {
    assert.ok(Object.hasOwn(effects, one.effect), `${name}: effect ${one.effect}`);
    assert.ok([0, 1, 2].includes(one.out) && typeof one.throws === 'boolean', name);
    if (one.calm) assert.ok(one.effect === 'any' && Object.hasOwn(calm, one.calm), `${name}: calm`);
    assert.ok(one.says && one.js && one.args.every((arg) => /^[a-z_]+[?*]?$/.test(arg)), name);
    for (const [mark, values] of Object.entries(one.marks ?? {}))
      assert.ok(one.flags.includes(mark) && values.length > 1, `${name}: ${mark}`);
    // What can be missing stands behind what cannot, and only the last can be many.
    const order = one.args.map((arg) => ({ '?': 1, '*': 2 })[arg.at(-1)] ?? 0);
    assert.deepEqual(order, order.toSorted(), name);
    assert.ok(order.filter((n) => n === 2).length < 2, name);
  }
  assert.deepEqual(Object.keys(operations).filter((name) => ends[name]), []); // prettier-ignore
});

// A tool may leave out what has no effect. That must not hold for anything that stops a program or throws.
test('what only checks is never taken for something without an effect', () => {
  for (const [name, { effect, out }] of Object.entries(operations)) {
    if (!out)
      assert.ok(['write', 'any', 'guard'].includes(effect), `${name} gives nothing and has the effect ${effect}`);
    if (effect === 'guard') assert.equal(out, 0, name);
  }
  assert.equal(operations.check.effect, 'guard');
  assert.equal(operations.assume.effect, 'guard');
});

test('what V8 has is mapped to operations that are there', () => {
  for (const [name, { is, note }] of Object.entries({ ...v8.bytecodes, ...v8.runtime })) {
    assert.deepEqual(is.filter((op) => !known.has(op)), [], name); // prettier-ignore
    if (v8.bytecodes[name] && !is.length) assert.ok(note, `${name} has no operation and no reason`);
  }
});

test('every bytecode of this build has its place', { skip }, () => {
  assert.deepEqual(bytecodes().toSorted(), Object.keys(v8.bytecodes).toSorted());
});

test('so has every function of V8 that its code generator calls', { skip }, () => {
  const folder = path.join(process.env.C1_SRC ?? 'C:/src/c1/src', 'v8/src/interpreter');
  const text = ['bytecode-generator.cc', 'bytecode-array-builder.cc'].map((file) => fs.readFileSync(path.join(folder, file), 'utf8')).join(''); // prettier-ignore
  const called = new Set([...text.matchAll(/Runtime::k(\w+)/g)].map(([, name]) => name));
  assert.ok(called.size > 50);
  assert.deepEqual([...called].filter((name) => !v8.runtime[name]), []); // prettier-ignore
  assert.deepEqual(INTRINSICS.filter((name) => !v8.runtime[`Inline${name}`]), []); // prettier-ignore
});

test('no operation belongs to a VM or to V8', () => {
  const words = /\b(pc|opcode|handler|dispatch|register|accumulator|bytecode|feedback|context)\b/i;
  for (const [name, { says, args }] of Object.entries(operations))
    assert.doesNotMatch(`${name.replaceAll('_', ' ')} ${args.join(' ')} ${says}`, words);
});

test('docs/IR.md has the table of these operations', () => {
  const text = read('docs/IR.md');
  assert.ok(withTable(text, { operations, ends }) === text, 'run node tools/ir-table.js');
});
