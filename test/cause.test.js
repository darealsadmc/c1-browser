import assert from 'node:assert/strict';
import test from 'node:test';
import { Causes } from '../src/cause.js';
import { desk } from './desk.js';
import { shop } from './shop.js';

const fn = (name) => ({ url: 'a.js', line: 1, column: 1, fn: name });
const said = (chain) => chain.map((w) => w.gap ?? `${w.what}${w.who ? `: ${w.who.fn}` : ''}`);

test('a chain goes from a worker through a message and a timer back to a click', () => {
  const causes = new Causes();
  causes.add('1:1', { task: 1, type: 2, name: 'click' }, []);
  causes.add('1:1', { task: 2, type: 1, name: 'setTimeout', cause: 1, value: 300 }, [fn('later'), fn('onclick')]);
  causes.sent(77, '1:1', 2, fn('ask'), [fn('ask')]);
  causes.add('1:2', { task: 1, type: 5, name: 'Worker.onmessage', edge: 77 }, []);
  causes.add('1:2', { task: 2, type: 2, name: 'message', cause: 1 }, []);
  assert.deepEqual(said(causes.why('1:2', 2)), [
    'the "message" event fired',
    'a message arrived',
    'sent the message: ask',
    'a timer went off',
    'set the timer, first for 300 ms: later',
    'called from: onclick',
    'the "click" event fired',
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
  assert.deepEqual(said(chain), [
    'the script ran for the first time: (top level)',
    'a script had been fetched',
    'the HTML asked for it',
  ]);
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

test('messages that go back and forth say how often', () => {
  const causes = new Causes();
  for (let i = 1; i <= 200; i++) {
    causes.sent(i, `1:${i % 2}`, i - 1, fn('ping'), [fn('ping')]);
    causes.add(`1:${(i + 1) % 2}`, { task: i, type: 5, name: 'Worker.onmessage', edge: i }, []);
  }
  assert.deepEqual(said(causes.why('1:1', 200)), [
    'a message arrived',
    'sent the message: ping',
    'the last 2 steps, 199 more times',
  ]);
});

// A click starts poll(), which sets a timer for itself.
function polling(rounds, wait = () => 50, name = () => 'poll') {
  const causes = new Causes();
  causes.add('1:1', { task: 1, type: 2, name: 'click' }, []);
  for (let i = 2; i <= rounds + 1; i++)
    causes.add('1:1', { task: i, type: 1, name: 'setTimeout', cause: i - 1, value: wait(i) }, [fn(name(i))]);
  return said(causes.why('1:1', rounds + 1));
}

test('a page that polls still says what began it', () => {
  const round = ['a timer went off', 'set the timer, first for 50 ms: poll'];
  assert.deepEqual(polling(2), [...round, ...round, 'the "click" event fired']);
  for (const rounds of [3, 11, 30, 1500])
    assert.deepEqual(polling(rounds), [
      ...round,
      `the last 2 steps, ${rounds - 1} more times`,
      'the "click" event fired',
    ]);
  const slower = polling(30, (i) => i * 100);
  assert.deepEqual(slower.slice(2), [
    'the last 2 steps, 29 more times, with other times to wait',
    'the "click" event fired',
  ]);
});

test('a chain that is not told to its end says so', () => {
  assert.match(polling(5000).at(-1), /goes on/);
  const varied = polling(30, undefined, (i) => `step${i}`);
  assert.equal(varied.length, 25);
  assert.match(varied.at(-1), /goes on/);
  assert.equal(polling(11, undefined, (i) => `step${i}`).at(-1), 'the "click" event fired');
});

test('what arrives later is in the next answer', () => {
  const causes = new Causes();
  assert.match(said(causes.why('1:1', 1))[0], /lost/);
  causes.add('1:1', { task: 1, type: 2, name: 'click' }, []);
  assert.deepEqual(said(causes.why('1:1', 1)), ['the "click" event fired']);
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

test('an agent reads the rounds in our words, from a file and from a saved session', async (t) => {
  const { call, file, save } = desk(t, { typed: true, mask: true });
  const polls = (site, at) => {
    site.add('Cause', { task: 501, type: 2, name: 'click' });
    for (let task = 502; task < 542; task++)
      site.add('Cause', { task, type: 1, name: 'setTimeout', value: 50, cause: task - 1, stack: at(2) });
    site.read(at(1), 'Navigator', 'get language', 'en-GB', { cause: 541 });
  };
  const recording = file('polls.c1rec', shop({ extra: polls }));
  for (const from of [{ recording }, { id: save(recording) }]) {
    const { events } = await call('events', { ...from, limit: 500 });
    const { event } = events.find((e) => JSON.stringify(e).includes('en-GB'));
    const { because } = await call('why', { event, ...(from.recording && from) });
    const words = because.map((s) => s.what);
    assert.ok(words.includes('the last 2 steps, 39 more times'), JSON.stringify(because));
    assert.deepEqual(because.at(-1), { what: 'an event fired', data: { event: 'click', source: 'untrusted_value' } });
  }
});
