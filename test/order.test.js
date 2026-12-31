// Two runs of a page start its code in the same order, or it is said where they part.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { compareOrder, knowsParser, OrderBook, packTurns } from '../src/order.js';
import { readRecording } from '../src/recording.js';

const varints = (list) =>
  Buffer.from(
    list.flatMap((n) => {
      const out = [];
      for (; n >= 128; n = Math.floor(n / 128)) out.push((n % 128) + 128);
      return [...out, n];
    }),
  );
const record = (kind, fields) => ({ process: 1, stream: 1, sequence: 0, time: 5, realm: 1, kind, fields });

test('reads turns and says in words what each was', () => {
  const book = new OrderBook();
  const stack = [{ script: 7, line: 3, column: 9 }];
  [
    record('StreamBegin', { type: 'page' }),
    record('RealmBegin', { url: 'https://t.example/?n=1' }),
    record('ScriptCompiled', { script: 7, url: 'https://t.example/a.js?v=2' }),
    record('Cause', { task: 1, type: 7, script: 7 }),
    record('Cause', { task: 2, type: 1, name: 'setTimeout', stack }),
    record('Cause', { task: 3, type: 2, name: 'load' }),
    // Cause, how often, when after the last one, and for several how long they took. The last cause was lost.
    record('Turns', { offset: 0, value: varints([1, 1, 5000, 2, 300, 10, 900, 3, 1, 4]) }),
    record('Turns', { offset: 302, value: varints([2, 1, 7000, 9, 1, 1]) }),
    record('Turns', { offset: 304 }),
  ].forEach((r) => book.add(r));
  const timer = 'task setTimeout from https://t.example/a.js:3:9';
  assert.deepEqual(book.threads(), [
    {
      thread: '1:1',
      url: 'https://t.example/?n=1',
      path: '',
      worker: false,
      turns: [
        ['script https://t.example/a.js', 1],
        [timer, 300],
        ['event load', 1],
        [timer, 1],
        ['not known', 1],
      ],
    },
  ]);
});

test('frames that run the same script are told apart', () => {
  const book = new OrderBook();
  const stack = [{ script: 7, line: 3, column: 9 }];
  const inside = (realm, kind, fields) => ({ ...record(kind, fields), realm });
  [
    record('StreamBegin', { type: 'page' }),
    record('RealmBegin', { url: 'https://t.example/', path: '0' }),
    inside(2, 'RealmBegin', { url: 'https://t.example/ad', path: '0/0' }),
    inside(3, 'RealmBegin', { url: 'https://t.example/ad', path: '0/1' }),
    record('Cause', { task: 1, type: 5, name: 'Window.onmessage', path: '0/1' }),
    inside(2, 'Cause', { task: 2, type: 1, name: 'setTimeout', stack }),
    inside(3, 'Cause', { task: 3, type: 1, name: 'setTimeout', stack }),
    record('Cause', { task: 4, type: 2, name: 'message', cause: 1 }),
    record('Turns', { offset: 0, value: varints([4, 1, 5, 2, 1, 5, 3, 1, 5]) }),
  ].forEach((r) => book.add(r));
  const [{ turns }] = book.threads();
  assert.deepEqual(
    turns.map(([what]) => what),
    ['message Window.onmessage of 0/1', 'task setTimeout from :3:9 in 0/0', 'task setTimeout from :3:9 in 0/1'],
  );
});

test('reads the turns the C++ side packed', () => {
  const book = new OrderBook();
  const { records } = readRecording(fs.readFileSync(path.join(import.meta.dirname, 'data/answers.c1rec')));
  book.add(record('Cause', { task: 3, type: 2, name: 'load' }));
  book.add(record('Cause', { task: 300, type: 2, name: 'click' }));
  for (const r of records) book.add({ ...r, process: 1, stream: 1 });
  assert.deepEqual(book.threads()[0].turns, [
    ['event load', 3],
    ['event click', 1],
  ]);
});

const run = (url, ...turns) => ({ url, worker: false, turns });

test('finds where two runs part', () => {
  const before = run('https://t.example/?n=1', ['a', 1], ['b', 3], ['c', 1]);
  const compare = (...turns) => compareOrder([before], [run('https://t.example/?n=2', ...turns)])[0];
  const same = compare(['a', 1], ['b', 3], ['c', 1]);
  assert.deepEqual([same.same, same.expected, same.got], [5, undefined, undefined]);
  const swapped = compare(['a', 1], ['c', 1], ['b', 3]);
  assert.deepEqual([swapped.same, swapped.expected, swapped.got], [1, 'b', 'c']);
  // One timer more, then one less.
  const more = compare(['a', 1], ['b', 4], ['c', 1]);
  assert.deepEqual([more.same, more.expected, more.got], [4, 'c', 'b']);
  const fewer = compare(['a', 1], ['b', 2], ['c', 1]);
  assert.deepEqual([fewer.same, fewer.expected, fewer.got], [3, 'b', 'c']);
  const short = compare(['a', 1]);
  assert.deepEqual([short.same, short.expected, short.got], [1, 'b', undefined]);
  const long = compare(['a', 1], ['b', 3], ['c', 1], ['d', 1]);
  assert.deepEqual([long.same, long.expected, long.got], [5, undefined, 'd']);
});

test('a page that was not recorded has nothing to compare with', () => {
  const [other] = compareOrder([run('https://t.example/')], [run('https://else.example/', ['a', 2])]);
  assert.deepEqual([other.turns, other.recorded, other.same], [2, 0, 0]);
});

test('the parser and the network have their place in the order, but are no code of the page', () => {
  const turns = [
    ['script a', 1],
    ['parser stops 100', 1],
    ['timer x', 1],
    ['network https://t.example/b', 1],
    ['timer x', 1],
    ['parser goes on', 1],
    ['script b', 1],
  ];
  const now = { thread: '1:1', url: 'https://t.example/', worker: false, turns };
  const before = { ...now, turns: [['script a', 1], ['timer x', 2], ['script b', 1]] }; // prettier-ignore
  assert.deepEqual([knowsParser([before]), knowsParser([now])], [false, true]);
  // The older recording has neither, and is the same all the same.
  const [report] = compareOrder([before], [now]);
  assert.deepEqual([report.turns, report.same, report.expected, report.got], [4, 4, undefined, undefined]);
  // A replay waits for the parser and not for the network, whose place is written behind all turns: no turns, behind 3.
  const tape = packTurns(turns).toString('latin1');
  assert.ok(tape.includes('parser stops 100') && tape.includes('parser goes on'));
  const address = 'network https://t.example/b';
  assert.ok(tape.endsWith(`script b\0\x03${String.fromCharCode(address.length)}${address}`));
  assert.ok(!packTurns(before.turns).includes(0));
});

// The end of an XMLHttpRequest says `load` before it is written down. A replay that held the answer back until that
// `load` had run waited a second for each one.
test('an answer is not held back for the events that it brings itself', () => {
  const at = 'network https://t.example/x';
  // Behind all turns: no turns, then for each answer how many more entries came before it, and its text.
  const isAt = (turns, ...behind) => {
    const places = behind.map((more) => `${String.fromCharCode(more, at.length)}${at}`).join('');
    const tape = packTurns(turns.map((what) => [what, 1])).toString('latin1');
    assert.ok(tape.endsWith(`\0${places}`), JSON.stringify([turns, tape]));
  };
  isAt(['timer a', 'event load', at], 1);
  isAt(['timer a', 'event progress', 'event load', at], 1);
  isAt(['event click', 'timer a', at], 2);
  // Of two answers in a row each has its own.
  isAt(['timer a', 'event load', at, 'event load', at], 1, 1);
});

test('an answer that code waited for has its place in the order', () => {
  const book = (causes, turns) => {
    const made = new OrderBook();
    const stack = [{ script: 7, line: 3, column: 9 }];
    [
      record('StreamBegin', { type: 'page' }),
      record('RealmBegin', { url: 'https://t.example/' }),
      record('ScriptCompiled', { script: 7, url: 'https://t.example/a.js' }),
      record('Cause', { task: 1, type: 7, script: 7 }),
      record('Cause', { task: 2, type: 1, name: 'setTimeout', stack }),
      record('Cause', { task: 3, type: 4, name: 'Window.fetch', stack }),
      ...causes,
      record('Turns', { offset: 0, value: varints(turns.flatMap((n) => [n, 1, 5])) }),
    ].forEach((r) => made.add(r));
    return made.threads();
  };
  const answered = [record('Cause', { task: 4, type: 10, cause: 3 })];
  const timersFirst = book(answered, [1, 2, 2, 4]);
  const answerFirst = book(answered, [1, 4, 2, 2]);
  const [timer, answer] = ['task setTimeout', 'answered Window.fetch'].map(
    (s) => `${s} from https://t.example/a.js:3:9`,
  );
  assert.deepEqual(timersFirst[0].turns, [
    ['script https://t.example/a.js', 1],
    [timer, 2],
    [answer, 1],
  ]);
  const [report] = compareOrder(timersFirst, answerFirst);
  assert.deepEqual([report.same, report.expected, report.got], [1, timer, answer]);
  assert.equal(compareOrder(timersFirst, timersFirst)[0].got, undefined);
  // A recording from before has no such turns, and that is no difference. Its other turns can still differ.
  const older = book([], [1, 2, 2]);
  const [with_] = compareOrder(older, answerFirst);
  assert.deepEqual([with_.turns, with_.same, with_.expected, with_.got], [3, 3, undefined, undefined]);
  assert.equal(compareOrder(book([], [2, 1, 2]), answerFirst)[0].got, 'script https://t.example/a.js');
  // Nothing waits for it: an answer that never comes would hold up all that is behind it.
  assert.ok(!packTurns(timersFirst[0].turns).toString('latin1').includes('answered'));
});

test('a page in a tab that began empty is compared with the page, a frame that stays empty is not renamed', () => {
  const threadOf = (...realms) => {
    const book = new OrderBook();
    book.add(record('StreamBegin', { type: 'page' }));
    realms.forEach(([url, path], n) => book.add({ ...record('RealmBegin', { url, path }), realm: n + 1 }));
    book.add(record('ScriptCompiled', { script: 7, url: 'https://t.example/a.js' }));
    book.add(record('Cause', { task: 1, type: 7, script: 7 }));
    book.add(record('Turns', { offset: 0, value: varints([1, 1, 5000]) }));
    return book.threads();
  };
  const [page, blank] = [['https://t.example/', '0'], ['about:blank', '0']]; // prettier-ignore
  const [report] = compareOrder(threadOf(page), threadOf(blank, page));
  assert.deepEqual([report.recorded, report.same, report.turns], [1, 1, 1]);
  assert.equal(threadOf(blank, ['https://t.example/ad', '0/1'])[0].url, 'about:blank');
});
