// How sure the program of a VM is stands in words of C1. An agent reads them as such, and not as text of a page.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { render } from '../src/untrusted.js';
import { Withheld } from '../src/without-contents.js';
import { desk } from './desk.js';

const SOURCE = fs.readFileSync(path.join(import.meta.dirname, '../src/candidates.js'), 'utf8');
const states = [
  ...[...SOURCE.matchAll(/(?:says\(|state: )'(\w+)'/g)].map(([, state]) => state),
  ...(/isEnough \? '(\w+)' : '(\w+)'/.exec(SOURCE) ?? []).slice(1),
];
const rows = [
  ...states.map((state) => ({ state })),
  ...['returned', 'left', 'a block of 64 steps', '3 blocks of twice 32 steps', '4 blocks of 32 rounds'].map(
    (compared) => ({ compared }),
  ),
];

test('what readingOf says is C1’s own', () => {
  const all = ['assumed', 'checked', 'differs', 'fits', 'fixed', 'none', 'open', 'wrong'];
  assert.deepEqual([...new Set(states)].sort(), all);
  for (const row of rows) assert.deepEqual(render(row, true), row);
  assert.equal(render({ state: 'assumed by a page' }, true).state.source, 'untrusted_data');
});

test('it stays on the level without contents too', (t) => {
  const withheld = new Withheld(desk(t).store.dir);
  for (const row of rows.filter((r) => r.state || /^(returned|left)$/.test(r.compared)))
    assert.deepEqual(withheld.answer(row), row);
});
