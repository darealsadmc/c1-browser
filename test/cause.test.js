import assert from 'node:assert/strict';
import test from 'node:test';
import { Causes } from '../src/cause.js';

const fn = name => ({ url: 'a.js', line: 1, column: 1, fn: name });
const said = chain => chain.map(w => w.gap ?? `${w.what}${w.who ? `: ${w.who.fn}` : ''}`);

test('a chain goes from a worker through a message and a timer back to a click', () => {
  const causes = new Causes();
  causes.add('1:1', { task: 1, type: 2, name: 'click' }, []);
  causes.add('1:1', { task: 2, type: 1, name: 'setTimeout', cause: 1, value: 300 }, [fn('later'), fn('onclick')]);
  causes.sent(77, '1:1', 2, fn('ask'), [fn('ask')]);
  causes.add('1:2', { task: 1, type: 5, name: 'Worker.onmessage', edge: 77 }, []);
  causes.add('1:2', { task: 2, type: 2, name: 'message', cause: 1 }, []);
  assert.deepEqual(said(causes.why('1:2', 2)), [
    'the "message" event fired', 'a message arrived', 'sent the message: ask',
    'a timer went off', 'set the timer, first for 300 ms: later', 'called from: onclick', 'the "click" event fired',
  ]);
});

test('an event that waited in a queue is said once, and a script says who put it into the page', () => {
  const causes = new Causes();
  causes.add('1:1', { task: 1, type: 1, name: 'load' }, [fn('open')]);
  causes.add('1:1', { task: 2, type: 2, name: 'load', cause: 1 }, []);
  assert.deepEqual(said(causes.why('1:1', 2)), ['the "load" event fired', 'brought it about: open']);
  causes.add('1:1', { task: 3, type: 1, name: 'PendingScript' }, []);
  causes.add('1:1', { task: 4, type: 7, name: '', cause: 3 }, [], { url: 'b.js' });
  const chain = causes.why('1:1', 4);
  assert.deepEqual(said(chain), ['the script ran for the first time: (top level)', 'a script had been fetched', 'the HTML asked for it']);
  assert.equal(chain[0].who.url, 'b.js');
});

test('what the recording cannot say is a gap', () => {
  const causes = new Causes();
  assert.match(causes.why('1:1', undefined).at(-1).gap, /not seen/);
  assert.match(causes.why('1:1', 9).at(-1).gap, /lost/);
  causes.add('1:1', { task: 1, type: 5, name: 'Worker.onmessage', edge: 5 }, []);
  assert.match(causes.why('1:1', 1).at(-1).gap, /who sent the message/);
  causes.add('1:1', { task: 2, type: 6, name: '' }, []);
  assert.match(causes.why('1:1', 2).at(-1).gap, /several answers/);
});

test('messages that go back and forth without end make a chain of limited length', () => {
  const causes = new Causes();
  for (let i = 1; i <= 200; i++) {
    causes.sent(i, `1:${i % 2}`, i - 1, fn('ping'), [fn('ping')]);
    causes.add(`1:${(i + 1) % 2}`, { task: i, type: 5, name: 'Worker.onmessage', edge: i }, []);
  }
  assert.equal(causes.why('1:1', 200).length, 24);
});

test('the first script of a worker says who started the worker', () => {
  const causes = new Causes();
  causes.add('1:1', { task: 1, type: 2, name: 'click' }, []);
  causes.worker('w.js', '1:1', 1, [fn('open')]);
  causes.add('1:2', { task: 1, type: 7, name: '' }, [], { url: 'w.js', inWorker: true });
  causes.add('1:1', { task: 2, type: 7, name: '' }, [], { url: 'w.js', inWorker: false });
  const first = 'the script ran for the first time: (top level)';
  assert.deepEqual(said(causes.why('1:2', 1)), [first, 'started the worker: open', 'the "click" event fired']);
  assert.deepEqual(said(causes.why('1:1', 2)), [first], 'the same script on a page');
});
