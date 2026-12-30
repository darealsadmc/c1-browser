// The tree of what made a value, as the C1 page draws it, and the links that the VM worker gives it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { treeOf } from '../interface/value-tree.js';
import { VmDesk } from '../src/vm-desk.js';
import { skip } from './hook.js';
import { traceFile } from './vm-loop.js';

const steps = (...links) => links.map(([made, ends = []]) => ({ of: { made, ends } }));
const drawn = (rows, name = (n) => n) =>
  rows.map(({ made, end, depth, also }) => `${'  '.repeat(depth)}${end === undefined ? name(made) : `end ${end}`}${also?.length ? ` also ${also.map(name)}` : ''}`); // prettier-ignore

test('what went into a value stands below it, and what it was mostly made of goes on at its depth', () => {
  // 0 = 1 + 2, 1 = 3 * 4, 2 was read
  const tree = treeOf(steps([[1, 2]], [[3, 4]], [[], [0]], [[]], [[]]), [{ kind: 'reading' }]);
  assert.deepEqual(drawn(tree), ['0', '  2', '    end 0', '1', '  3', '4']);
});

test('a constant stands in the formula and is no row', () => {
  assert.deepEqual(drawn(treeOf(steps([[], [0, 1]]), [{ kind: 'constant' }, { kind: 'input' }])), ['0', '  end 1']);
});

test('what went into two instructions stands there once, and the other one names it', () => {
  assert.deepEqual(drawn(treeOf(steps([[1, 2]], [[2]], [[]]), [])), ['0 also 2', '1', '2']);
});

test('a chain of thousands is as deep as its branches', () => {
  // Each round takes the one before and one character.
  const rounds = 5000;
  const made = Array.from({ length: rounds }, (_, n) => [n + 1 < rounds ? [2 * (n + 1), 2 * n + 1] : [2 * n + 1]]);
  const tree = treeOf(steps(...made.flatMap((own) => [own, [[]]])), []);
  assert.equal(tree.length, 2 * rounds);
  assert.equal(Math.max(...tree.map((r) => r.depth)), 1);
  assert.deepEqual(new Set(tree.map((r) => r.made)).size, 2 * rounds);
});

test('nothing gives no rows', () => assert.deepEqual(treeOf([], []), []));

test(
  'the links of an answer name the steps that went into each, also when others only picked a cell',
  { skip },
  async (t) => {
    // 5 + 6 on a stack, behind two numbers that only moved its top. The input times that is what the script gives.
    const source = `(function (x) { var c = [1, 1, 1, 1, 2, 1, 5, 1, 6, 2, 0, 3, 4], s = [], p = 0, on = true;
    while (on) switch (c[p++]) { case 0: s.push(x); break; case 1: s.push(c[p++]); break;
      case 2: { const r = s.pop(); s.push(s.pop() + r); break; }
      case 3: { const r = s.pop(); s.push(s.pop() * r); break; } case 4: on = false; break; } return s.pop(); })(7)`;
    const bytes = new Uint8Array(fs.readFileSync(await traceFile(t, source)));
    const desk = new VmDesk(
    async (question) => (question.startsWith('state') ? { parts: [{ number: 1, size: bytes.length }] } : bytes.slice(Number(question.split('/')[2])).buffer),
    () => {},
  ); // prettier-ignore
    await desk.threads();
    await desk.open();
    const { made, ends, all } = desk.origin({ slot: 'stack[1]', n: 8 });
    assert.ok(all.picked > 0);
    assert.deepEqual(
      drawn(treeOf(made, ends), (n) => made[n].value),
      ['77', '  7', `    end ${ends.findIndex((e) => e.kind === 'input' && e.value === '7')}`, '11', '  5', '6'],
    );
  },
);
