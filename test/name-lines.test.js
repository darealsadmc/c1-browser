// The lines in which the C1 page leaves names. Whoever can write into the profile can write anything into them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isName, readNameLines } from '../src/name-lines.js';

const script = 'a'.repeat(64);
const created = '2026-12-29T10:00:00.000Z';
const name = { id: 'n1', do: 'name', kind: 'handler', script, start: 10, opcode: "9'1", name: 'xor', note: 'r[a] ^= r[b]', refs: ['step 5'], by: 'person', person: true, created }; // prettier-ignore
const check = { id: 'c1', do: 'check', of: 'n1', agrees: false, why: 'it adds', by: 'person', person: true, created };
const lines = (...list) => list.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)) + '\n').join('');

test('names and checks come back as they were written, in their order', () => {
  const text = lines(name, check, { ...name, id: 'n2', name: 'mix' });
  const { names, checks, read } = readNameLines(text);
  const { do: _n, ...first } = name;
  const { do: _c, ...only } = check;
  assert.deepEqual(names, [first, { ...first, id: 'n2', name: 'mix' }]);
  assert.deepEqual(checks, [only]);
  assert.equal(read, text.length);
});

test('a line that nobody can use does not stop the others, and one without an end waits', () => {
  const bad = [
    '{"id":',
    'null',
    '7',
    { ...name, name: 'x"><img src=x>' },
    { ...name, script: 'short' },
    { ...name, start: -1 },
    { ...name, kind: 'function' },
    { ...name, note: 'n'.repeat(1001) },
    { ...name, created: 'yesterday' },
    { ...check, agrees: 'yes' },
    { ...name, do: 'delete' },
  ];
  const whole = lines(...bad, name);
  const { names, checks, read } = readNameLines(whole + JSON.stringify(check));
  assert.deepEqual([names.length, checks.length, read], [1, 0, whole.length]);
});

test('only the word true makes a person', () => {
  const { names } = readNameLines(lines({ ...name, person: 'true' }, { ...name, person: undefined }));
  assert.deepEqual(
    names.map((n) => n.person),
    [false, false],
  );
});

test('a name is short and has nothing in it that a page or an agent could take for more', () => {
  for (const good of ['xor', '_r.b', 'get property', '$x-2']) assert.ok(isName(good), good);
  for (const bad of ['', '2x', 'a\nb', '<b>', 'a'.repeat(61), undefined, 7]) assert.ok(!isName(bad), String(bad));
});
