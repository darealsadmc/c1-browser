// What the reading side makes of calls outside the list of watched APIs, of properties that are looked for by name, and
// of a database whose answer comes later. The recordings are written here, so no browser is needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SecretSources, isStore } from '../src/secret-sources.js';
import { Session } from '../src/session.js';
import { Recording } from './write-recording.js';

const FRAME = '1'.repeat(32);
const text = (value) => ({ value, kind: 'string' });
const NOTHING = Buffer.alloc(0);
const at = (line) => [{ script: 1, line, column: 3 }];

function recording(calls) {
  const r = new Recording();
  r.add('PartBegin', { value: Date.UTC(2026, 0, 1) }, { process: 0, stream: 0, at: 0 });
  r.add('StreamBegin', { version: 1, type: 'page', result: 1, flags: 1 }, { realm: 0 });
  r.add('RealmBegin', { url: 'https://a.example/', frame: FRAME, top: FRAME, path: '0' });
  r.add('ScriptCompiled', { script: 1, url: 'https://a.example/a.js', source: 'x', stack: [] });
  for (const [kind, fields] of calls) r.add(kind, kind === 'ApiCall' ? { total: 1, count: 1, ...fields } : fields);
  r.add('RingEnd', { count: 0, result: 1, total: 0 }, { stream: 0, realm: 0 });
  return r.bytes;
}
function takes(calls) {
  const session = new Session();
  session.feed(recording(calls));
  session.end();
  return session.items.filter((i) => i.kind === 'take');
}

test('a call that builds the page stands in a group of its own, with its line', () => {
  const [made] = takes([
    [
      'ApiCall',
      {
        api: 'Document',
        name: 'createElement',
        flags: 2,
        value: NOTHING,
        valueKind: 'object HTMLElement',
        stack: at(4),
      },
    ],
  ]);
  assert.deepEqual([made.name, made.group, made.who.line], ['Document.createElement', 'Page building', 4]);
});

test('looking for a name, listing names and setting a style say what was done', () => {
  const how = takes([
    [
      'ApiCall',
      { api: 'Storage', name: 'in', flags: 1, value: 1, valueKind: 'boolean', arguments: [text('id')], stack: at(1) },
    ],
    ['ApiCall', { api: 'Storage', name: 'keys', flags: 1, value: 'id\nother', stack: at(2) }],
    [
      'ApiCall',
      {
        api: 'CSSStyleDeclaration',
        name: 'setProperty',
        flags: 3,
        value: NOTHING,
        valueKind: 'undefined',
        stack: at(3),
      },
    ],
  ]).map((i) => [i.name, i.how, i.group]);
  assert.deepEqual(how, [
    ['Storage.in', 'looked for by name', 'Storage'],
    ['Storage.keys', 'listed', 'Storage'],
    ['CSSStyleDeclaration.setProperty', 'set by name', 'Page building'],
  ]);
});

const STORED = 'db-secret-8f3a1c77e2';
const DATABASE = [
  [
    'ApiCall',
    {
      api: 'IDBObjectStore',
      name: 'put',
      value: NOTHING,
      valueKind: 'object IDBRequest',
      arguments: [{ value: JSON.stringify({ id: STORED }), kind: 'json' }, text('name-of-the-entry-1')],
      stack: at(1),
    },
  ],
  [
    'ApiCall',
    {
      api: 'IDBObjectStore',
      name: 'get',
      edge: 9,
      value: NOTHING,
      valueKind: 'object IDBRequest',
      arguments: [text('name-of-the-entry-1')],
      stack: at(2),
    },
  ],
  ['ApiCall', { api: 'IDBRequest', name: 'get result', value: `again-${STORED}`, stack: at(3) }],
  ['ApiAnswer', { edge: 9, result: 1, value: `again-${STORED}` }],
];

test('the answer of a database names the call that asked for it', () => {
  const answer = takes(DATABASE).find((i) => i.how === 'was answered');
  assert.deepEqual([answer.name, answer.group, answer.who.line], ['IDBObjectStore.get', 'Storage', 2]);
  assert.deepEqual(answer.mark, [7, 1, 6], 'the value is in the record of the answer');
});

test('what is read from a stream in parts is one answer', () => {
  const call = { api: 'Response', name: 'get body', edge: 4, value: NOTHING, valueKind: 'object ReadableStream' };
  const part = (value, flags) => ['ApiAnswer', { edge: 4, result: 1, value: Buffer.from(value), flags }];
  const read = (...answers) => {
    const session = new Session();
    session.feed(recording([['ApiCall', { ...call, stack: at(2) }], ...answers]));
    const given = session.items.filter((i) => i.how === 'was answered');
    return given.map((i) => [String(session.raws.get(i.id).value), i.mark.at(-1)]);
  };
  assert.deepEqual(
    read(part('{"a":', 1)).map(([value]) => value),
    ['{"a":'],
    'what came by now',
  );
  const [[value, first], ...others] = read(part('{"a":', 1), part('1}', 1), part('', 0), part('late', 0));
  assert.deepEqual([value, others], ['{"a":1}', []]);
  assert.equal(first, read(part('{"a":', 1))[0][1], 'it stays the same event when more comes');
});

test('what a database keeps is a secret, and the names of its entries are not', (t) => {
  assert.ok(isStore('IDBObjectStore.put') && isStore('IDBRequest.get result') && !isStore('IDBFactory.open'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-calls-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.c1rec');
  fs.writeFileSync(file, recording(DATABASE));
  const kept = [];
  const sources = new SecretSources({ add: (value) => kept.push(value), addBrowser() {}, addNamed() {} }, () => {});
  sources.read({ all: () => [] }, {}, [file]);
  assert.deepEqual(kept, [JSON.stringify({ id: STORED }), `again-${STORED}`]);
});
