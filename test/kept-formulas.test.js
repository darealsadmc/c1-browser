// The rule for what stays known when an instruction of a VM begins, on formulas made by hand.
import assert from 'node:assert/strict';
import test from 'node:test';
import { KeptFormulas, KeptNode } from '../src/kept-formulas.js';
import { countedFrom } from '../src/counted-from.js';
import { Ref } from '../src/shadow.js';

const PROGRAM = new Ref(7, 'Array', '');
const num = (v) => ({ op: 'const', args: [], v });
const plus = (a, b) => ({ op: '+', args: [a, b], v: a.v + b.v });
const program = () => ({ op: 'reg', args: [], code: 1, name: 'r0', v: PROGRAM });
const entry = (key, v) => ({ op: 'cell', args: [program(), key], v, cell: `7.${key.v}` });

// An instruction whose number was read at `C[p++]` with p = 10, by an interpreter with p in r1.
function begun({ puts = [], ...more } = {}) {
  const p = { op: 'reg', args: [], code: 1, name: 'r1', v: 10 };
  const kept = new KeptFormulas({
    nameOf: ({ op, code, name }) => (op === 'reg' ? `f${code}.${name}` : null),
    unitAt: ({ args: [object] }) => ({ program: object.v.id }),
    rewritten: { wasPut: (id, address) => id === 7 && puts.includes(address) },
  });
  const read = entry(p, 3);
  const run = { pc: 'f1.r1', by: 1, program: 7, asWritten: new Set(['f1.r5']) };
  const about = { value: read, read, key: p, run, origin: countedFrom(p), position: null, now: 5, ...more };
  return { p, read, kept, run, about, rule: kept.ofInstruction(about) };
}

test('what was made of the number of the instruction stays, with constants and nothing else', () => {
  const { read, rule } = begun({ origin: null });
  const other = { op: 'reg', args: [], code: 1, name: 'r2', v: 4 };
  assert.ok(rule.keeps(read));
  assert.ok(rule.keeps(plus(read, num(1))));
  assert.ok(!rule.keeps(plus(read, other)));
  assert.ok(!rule.keeps(num(1)), 'a constant is one without the rule');
});

test('an operand that was read ahead stays, one of the instruction before does not', () => {
  const { p, rule } = begun();
  assert.ok(rule.keeps(entry(plus(p, num(1)), 8)));
  assert.ok(rule.keeps(plus(entry(plus(p, num(1)), 8), entry(plus(p, num(2)), 9))));
  const before = { ...p, v: 8 }; // What the position was then
  assert.ok(!rule.keeps(entry(plus(before, num(1)), 8)));
  assert.ok(!rule.keeps(plus(entry(plus(p, num(1)), 8), { op: 'reg', args: [], code: 1, name: 'r2', v: 4 })));
});

test('without an origin nothing that was read ahead is looked for', () => {
  const { p, rule } = begun({ origin: null });
  assert.ok(!rule.keeps(entry(plus(p, num(1)), 8)));
});

test('the position itself, a place that the program wrote over and one read again at its own place do not stay', () => {
  const { p, about, kept } = begun();
  const next = plus(p, num(1));
  assert.ok(kept.ofInstruction(about).keeps(next));
  assert.ok(!kept.ofInstruction({ ...about, position: next }).keeps(next));
  const operand = entry(plus(p, num(1)), 8);
  assert.ok(!begun({ puts: [11] }).rule.keeps(operand));
  assert.ok(!kept.ofInstruction(about).keeps(operand, '7.11'));
  assert.ok(kept.ofInstruction(about).keeps(operand, '7.12'));
});

test('what an earlier instruction put elsewhere does not stay, what this one put there does', () => {
  const { p, about, kept } = begun();
  const [before, now] = [entry(plus(p, num(1)), 8), entry(plus(p, num(2)), 9)];
  kept.wasPut(before, 4);
  kept.wasPut(before, 5); // The first time counts
  kept.wasPut(now, 5);
  const rule = kept.ofInstruction(about);
  assert.ok(!rule.keeps(before));
  assert.ok(rule.keeps(now));
});

test('a rule goes by its own instruction, also when it is asked after the next one began', () => {
  const { p, about, kept, rule } = begun();
  const operand = entry(plus(p, num(1)), 8);
  const q = { ...p, v: 12 };
  const later = kept.ofInstruction({ ...about, key: q, origin: countedFrom(q), now: 6 });
  assert.ok(!later.keeps(operand));
  assert.ok(rule.keeps(operand));
});

test('at the beginning of a loop only the number of the instruction stays', () => {
  const { read } = begun();
  const rule = new KeptNode(read);
  assert.ok(rule.keeps(read));
  assert.ok(!rule.keeps(plus(read, num(1))));
});
