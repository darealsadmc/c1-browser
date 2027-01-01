// What two recordings with other input say about a place that picks code by a number: isVm() of src/is-vm.js and the
// same in Rust. two-recordings.js says what can be set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isVm } from '../src/is-vm.js';
import { skip as noCore } from './built-core.js';
import { skip } from './hook.js';
import { saysOf } from './random-lifts.js';
import { fresh, liftOf } from './told-lifts.js';
import { recordedTwice } from './two-recordings.js';

const aboutOf = ({ cut, total, dispatch }) => ({ cut, total, picker: dispatch.code, count: dispatch.count });

test('what two recordings say about a place is the same in Rust', { skip: skip || noCore }, async (t) => {
  const [lines, names, mine] = [[], [], []];
  for await (const [name, lifted, other] of recordedTwice()) {
    names.push(name);
    mine.push(isVm(lifted, other));
    lines.push(
      liftOf(fresh(lifted), { ...aboutOf(lifted), ...(other && { other: JSON.parse(liftOf(fresh(other))) }) }),
    );
  }
  // Without another recording there is only what is said about the first.
  const others = saysOf('verdict', lines).map(([, compared, signs]) => compared ?? signs);
  const differ = names.filter((_, n) => JSON.stringify(others[n]) !== JSON.stringify(mine[n]));
  assert.deepEqual(differ, []);
  const count = Map.groupBy(mine, ({ verdict }) => verdict);
  t.diagnostic([...count].map(([verdict, all]) => `${all.length} ${verdict}`).join(', '));
  for (const verdict of ['vm', 'possible', 'list', 'apart', 'parser'])
    assert.ok(count.has(verdict), `none is ${verdict}`);
});
