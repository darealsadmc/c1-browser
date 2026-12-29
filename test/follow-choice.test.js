// What only picked a cell is no part of a value, however far it is followed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { VmView } from '../src/vm-view.js';
import { run, skip } from './hook.js';

const HANDLERS = `case 0: s.push(x); break; case 1: s.push(c[p++]); break;
  case 2: { const r = s.pop(); s.push(s.pop() + r); break; }
  case 3: s.push('Quartz'.charCodeAt(s.pop())); break; case 4: on = false; break;`;
const viewOf = async (program) => {
  const source = `(function (x) { var c = [${program}], s = [], p = 0, on = true;
    while (on) switch (c[p++]) { ${HANDLERS} } return s.pop(); })(5)`;
  const { recording } = await run(source, true, null, ['--steps']);
  const lifted = lift(recording.records);
  return new VmView(lifted, explain(lifted));
};

test(
  'steps that only moved the top of the stack are told apart from those that made a value',
  { skip, todo: 'Follow a VM value' },
  async () => {
    const view = await viewOf([1, 1, 1, 1, 2, 1, 5, 1, 6, 2, 4]);
    const { made } = view.origin('stack[1]', 6); // 5 + 6
    assert.equal(made[0].value, '11');
    const steps = new Set(made.filter((m) => m.how !== 'choice').map((m) => m.step));
    assert.deepEqual([...steps].sort(), [3, 4, 5]);
  },
);

test(
  'what is made of a character does not count as calculated with its index',
  { skip, todo: 'Follow a VM value' },
  async () => {
    const view = await viewOf([0, 3, 1, 7, 2, 1, 1, 2, 1, 2, 2, 4]);
    const { uses } = view.uses('stack[0]', 1); // The index 5
    const added = uses.filter((u) => u.kind === 'made' && u.value === String('Quartz'.charCodeAt(5) + 7));
    assert.ok(added.length > 0);
    assert.deepEqual(added.map((u) => u.how), added.map(() => 'choice')); // prettier-ignore
  },
);
