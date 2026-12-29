// A replay finds each script of the recording again, also code that a page makes itself with another text every time.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Unpacker } from '../src/answers.js';
import { OrderBook } from '../src/order.js';
import { measure, packScripts, ScriptBook, textKey } from '../src/script-table.js';
import { makeTapes, readTables, readTapes } from '../src/tape.js';

const record = (kind, fields, realm = 1, stream = 1) => ({
  process: 1,
  stream,
  sequence: 0,
  time: 5,
  realm,
  kind,
  fields,
});
const bookOf = (records) => {
  const book = new ScriptBook();
  for (const r of records) book.add(r);
  return book;
};

test('a text is measured without the white space around it', () => {
  assert.deepEqual(textKey('a'), { length: 1, hash: 0xe40c292c }); // The published value of FNV-1a for this letter
  assert.deepEqual(measure('\n\r\n  f()\n '), {
    whole: textKey('\n\r\n  f()\n '),
    core: textKey('f()'),
    before: 5,
    lines: 2,
    columns: 2,
  });
  assert.deepEqual(measure('\u2028\u3000f()\ufeff').core, textKey('f()'));
  const { lines, columns, before } = measure('f()');
  assert.deepEqual([lines, columns, before], [0, 0, 0]);
  assert.equal(measure(' \n ').core.length, 0);
});

test('knows who made a script, or by which address it was loaded', () => {
  const stack = [{ script: 7, line: 3, column: 9 }];
  const book = bookOf([
    record('StreamBegin', { type: 'page' }),
    record('RealmBegin', { url: 'https://t.example/', path: '0' }),
    record('ScriptCompiled', { script: 7, url: 'https://t.example/a.js?v=2', source: 'load()' }),
    record('ScriptCompiled', { script: 8, source: '\nbody', stack }),
    record('Cause', { task: 1, type: 1, name: 'setTimeout', stack }),
    record('Cause', { task: 2, type: 1, name: 'then', cause: 1 }),
    record('ScriptCompiled', { script: 9, source: 'later()', cause: 2 }),
    record('ScriptCompiled', { script: 10, url: 'https://t.example/b.js', source: 'b()', cause: 2 }),
    // What an extension runs beside the page is not the page's.
    record('RealmBegin', { url: 'https://t.example/', world: 3 }, 2),
    record('ScriptCompiled', { script: 11, source: 'extension()' }, 2),
    record('StreamBegin', { type: 'worker' }, 1, 2),
    record('RealmBegin', { url: 'blob:https://t.example/1' }, 1, 2),
    record('ScriptCompiled', { script: 7, url: 'blob:https://t.example/1', source: 'work()' }, 1, 2),
  ]);
  const [page, worker, ...more] = book.tables();
  assert.equal(more.length, 0);
  assert.deepEqual([page.path, page.worker, worker.worker], ['0', false, true]);
  const loader = book.number('1:1', 7);
  assert.deepEqual(
    page.scripts.map((s) => s.call),
    [undefined, { ...stack[0], script: loader }, { ...stack[0], script: loader }, undefined],
  );
  assert.notEqual(worker.scripts[0].script, loader, 'two threads can use the same number');

  // Two visits differ in queries and in the numbers of blobs, and the rows do not.
  const first = new Unpacker(packScripts(page.scripts));
  const row = Array.from({ length: 12 }, () => first.varint());
  const key = textKey('load()');
  const address = textKey('https://t.example/a.js').hash;
  assert.deepEqual(row, [loader, 0, 0, 0, address, 6, key.hash, 6, key.hash, 0, 0, 0]);

  const tape = makeTapes([], undefined, [], book.tables());
  assert.equal(readTapes(tape).length, 0);
  const [again] = readTables(tape);
  assert.deepEqual([again.url, again.path, again.worker], ['https://t.example/', '0', false]);
  assert.ok(again.packed.equals(packScripts(page.scripts)));
  assert.ok(makeTapes([], undefined, [], readTables(tape)).equals(tape), 'an experiment writes them as they were');
});

test('the order of a replay is told in the lines of the recording', () => {
  const book = new OrderBook();
  const place = { script: 7, line: 3, column: 9 };
  for (const r of [
    record('StreamBegin', { type: 'page' }),
    record('ScriptCompiled', { script: 7, url: '' }),
    // Recorded script, same text, two lines and four units now, six lines and no units then, and the units before both.
    record('ScriptMatch', { script: 7, value: Buffer.from([1, 1, 2, 4, 6, 0, 6, 6]) }),
    record('Cause', { task: 1, type: 1, name: 'setTimeout', stack: [place] }),
    record('Cause', { task: 2, type: 1, name: 'setTimeout', stack: [{ ...place, line: 4 }] }),
    record('Turns', { offset: 0, value: Buffer.from([1, 1, 5, 2, 1, 5]) }),
  ])
    book.add(r);
  assert.deepEqual(
    book.threads()[0].turns.map(([what]) => what),
    ['task setTimeout from :7:5', 'task setTimeout from :8:9'],
  );
});
