// The lines in which the C1 page leaves names. Whoever can write into the profile can write anything into them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isName, isSameEvent, markedAs, readNameLines } from '../src/name-lines.js';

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

const call = { kind: 'take', name: 'Screen.width', at: 1_800_000_000_000.4, mark: [12, 3, 77] };
const request = { kind: 'send', url: 'https://shop.example/event', at: 1_800_000_000_100 };
const mark = { id: 'm1', do: 'mark', on: markedAs(call), color: 'red', text: 'asked twice', about: 'Screen.width', by: 'person', person: true, created }; // prettier-ignore

test('marks come back as they were written, and broken ones are left out', () => {
  const { do: _, ...first } = mark;
  const onScript = { ...mark, id: 'm2', on: { script }, color: '', text: '' };
  const bad = [
    { ...mark, on: undefined },
    { ...mark, on: { script: 'short' } },
    { ...mark, on: { ...mark.on, mark: [1, 2] } },
    { ...mark, on: { ...mark.on, at: '5' } },
    { ...mark, color: 'url(//evil.example)' },
    { ...mark, text: 'x'.repeat(1001) },
    { ...mark, text: undefined },
  ];
  const { marks, names } = readNameLines(lines(mark, ...bad, onScript, name));
  assert.deepEqual(marks[0], first);
  assert.deepEqual([marks.map((m) => m.id), names.length], [['m1', 'm2'], 1]);
});

test('a mark finds its event by the record, although a saved session rounds the time', () => {
  const on = markedAs(call);
  assert.ok(isSameEvent(on, { ...call, at: 1_800_000_000_000 }));
  assert.ok(!isSameEvent(on, { ...call, mark: [12, 3, 78] }), 'the next record of the same call');
  assert.ok(!isSameEvent(on, { ...call, at: call.at + 60_000 }), 'the same numbers in another recording');
  assert.ok(!isSameEvent(on, { ...call, mark: undefined }), 'an event without a record');
});

test('a request has no record, so its address and time decide', () => {
  const on = markedAs(request);
  assert.ok(isSameEvent(on, { ...request, at: request.at + 40 }));
  assert.ok(!isSameEvent(on, { ...request, url: 'https://shop.example/other' }));
  assert.ok(!isSameEvent(on, { ...request, at: request.at + 5000 }));
  assert.ok(!isSameEvent({ script }, request));
});
