// Addresses in a recording that is given away: what in a path belongs to one visitor.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { shareRecording, tellShared } from '../src/share.js';
import { shop } from './shop.js';

function shared(t, place) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const [from, to] = ['own.c1rec', 'shared.c1rec'].map((name) => path.join(dir, name));
  fs.writeFileSync(from, shop({ extra: (site, at) => site.request(at(1), `https://shop.example/${place}`) })); // prettier-ignore
  const told = tellShared(shareRecording([from], to)).join('\n');
  return { copy: fs.readFileSync(to, 'latin1'), told };
}

test('a long number, a UUID and an address of a mailbox are taken out', (t) => {
  for (const part of ['1234567', '6f9619ff-8b86-d011-b42d-00c04fc964ff', 'anna%40mail.test'])
    assert.ok(!shared(t, `of/${part}`).copy.includes(part), part);
});

for (const [what, place] of [
  ['the token of a reset link', 'reset/Ab3dE9fGh2'],
  ['an invitation', 'invite/kQzTr9xLmB7w'],
  ['a number in hex', 't/9f8a7c6b5d4e'],
  ['a long key without a digit', 'k/abcdefghijKLMNOPqrstuvwxyz'],
])
  test(`${what} is not in the copy`, { todo: 'What a shared recording keeps' }, (t) => {
    assert.ok(!shared(t, place).copy.includes(place.split('/')[1]));
  });

test('paths that stay are shown to the person who gives it away', { todo: 'What a shared recording keeps' }, (t) => {
  const { copy, told } = shared(t, 'users/anna-meier/profile');
  assert.ok(!copy.includes('anna-meier') || told.includes('anna-meier'));
});
