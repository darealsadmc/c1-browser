// Two runs can send the same things in another order, or the same letters as another kind of message. A server can tell
// both, so `test`, what_if and `diff` must not call them the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { judge, outcome } from '../src/experiment.js';
import { movedRequests } from '../src/request-moves.js';
import { sentIn } from '../src/sent-fields.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const HOME = 'https://t.example/';
const SOCKET = 'wss://t.example/live';

// visit('a b?x=1 …', more): a run that asked for these addresses. `name@worker` is asked by a worker, `name!` by no
// script. `more.messages` are sent through a socket: [opcode, text].
function visits(t) {
  const store = Store.temporary();
  t.after(() => store.remove());
  const visit = (asked, { messages = [], label } = {}) => {
    const instance = store.insert('instances', { label, url: HOME, started: '1', ended: '2', config: '{}' });
    for (const word of asked.split(' ').filter(Boolean)) {
      const [, name, target = 'page', other] = /^([^@!]+)(?:@(\w+))?(!)?$/.exec(word);
      const initiator = JSON.stringify({ type: other ? 'parser' : 'script' });
      store.insert('requests', { instance, target, url: HOME + name, method: 'GET', type: 'Fetch', status: 200, initiator }); // prettier-ignore
    }
    const bytes = ([opcode, text]) => ({ instance, url: SOCKET, direction: 'sent', opcode, bytes: Buffer.from(text) });
    store.putFrames(messages.map(bytes));
    return instance;
  };
  return { store, visit, sent: (...all) => sentIn(store, visit(...all)) };
}
const run = (sent) => ({ sent, asked: new Map(), report: {} });
const changedIn = ([recorded, plain], after) => outcome(recorded, run(plain), run(after)).changed;
const at = (name) => `GET ${HOME}${name}#1 (order of requests)`;

for (const [name, was, now, moved] of [
  ['two requests that changed places', 'a b', 'b a', ['a']],
  ['one that came first and now comes last, once', 'a b c d', 'b c d a', ['a']],
  ['one that came last and now comes first, once', 'a b c d', 'd a b c', ['d']],
  ['one that moved in the middle', 'a b c d', 'a c b d', ['b']],
  ['two pairs', 'a b c d', 'b a d c', ['a', 'c']],
  ['requests of one worker', 'a@w b@w c', 'b@w a@w c', ['a']],
  ['one beside a request that is new', 'a b', 'b new a', ['a']],
  ['one beside a request that is gone', 'a gone b', 'b a', ['a']],
])
  test(`${name}: told with its name`, (t) => {
    const { sent } = visits(t);
    const before = [sent(was), sent(was)];
    const after = sent(now);
    assert.deepEqual(changedIn(before, after), moved.map(at));
    assert.equal(judge(before, after, { expect: 'same' }).result, 'fail');
    assert.equal(judge(before, after, { expect: 'changes' }).result, 'pass');
    assert.equal(judge(before, after, { expect: 'changes', where: `/${moved[0]}#` }).result, 'pass');
    assert.deepEqual(changedIn(before, sent(was)), []);
    assert.deepEqual(before.map((x) => Object.keys(x).filter((f) => f.endsWith('(order of requests)'))), [[], []]); // prettier-ignore
  });

for (const [name, first, second, now, moved] of [
  ['that changes by itself', 'a b', 'b a', 'b a', []],
  ['that changes by itself, beside one that does not', 'a b c', 'b a c', 'c a b', ['c']],
  ['of a page and its worker', 'a b@w', 'a b@w', 'b@w a', []],
  ['of what no script asked for', 'a! b', 'a! b', 'b a!', []],
  ['of what the recording has no worker for', 'a b', 'a b@w', 'b@w a', []],
  ['of a request that is not in every run', 'a b', 'a', 'b a', []],
])
  test(`the order ${name} is no difference`, (t) => {
    const { sent } = visits(t);
    assert.deepEqual(changedIn([sent(first), sent(second)], sent(now)), moved.map(at));
  });

test('a value that moves by itself does not hide another order', (t) => {
  const { sent } = visits(t);
  const before = [sent('a?t=1 b'), sent('a?t=2 b')];
  const { changed, moves } = outcome(before[0], run(before[1]), run(sent('b a?t=3')));
  assert.deepEqual([changed, moves], [[at('a')], [`GET ${HOME}a#1 query.t`]]);
  assert.equal(judge(before, sent('b a?t=3'), { expect: 'same' }).result, 'fail');
});

test('in mixed orders of two threads, what is not named kept its place', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const mix = (list) => {
    const keys = new Map(list.map((one) => [one, random(1000)]));
    return list.toSorted((a, b) => keys.get(a) - keys.get(b));
  };
  const placeIn = (list, at) => list.findIndex((one) => one.at === at);
  const seen = { named: 0, quiet: 0 };
  for (let round = 0; round < 400; round++) {
    const make = (_, n) => ({ at: `r${n}`, target: n % 3 ? 'page' : 'worker', isScript: n !== 4 });
    const first = Array.from({ length: 2 + random(9) }, make);
    const runs = [first, round % 2 ? first : mix(first), round % 5 ? mix(first) : first];
    const named = movedRequests(runs);
    const names = named.map(({ at }) => at);
    seen[names.length ? 'named' : 'quiet']++;
    assert.equal(new Set(names).size, names.length);
    for (const x of first)
      for (const y of first) {
        const [a, b, after] = runs.map((list) => placeIn(list, x.at) < placeIn(list, y.at));
        const isTold = names.includes(x.at) || names.includes(y.at);
        const isDecided = x.target === y.target && x.isScript && y.isScript && a === b;
        if (x !== y && isDecided && !isTold) assert.equal(after, a, `${x.at} and ${y.at} of round ${round}`);
      }
    for (const { places } of named) assert.deepEqual([places[0] === places[1], places[1] === places[2]], [true, false]);
  }
  assert.ok(seen.named > 100 && seen.quiet > 50, JSON.stringify(seen));
});

const FIELD = `WebSocket ${SOCKET} message#`;
const [TEXT, BYTES] = [1, 2];
for (const [name, was, now, changed] of [
  ['a text that is sent as bytes', [[TEXT, 'hello']], [[BYTES, 'hello']], [`${FIELD}1 data (bytes)`]],
  ['bytes that are sent as a text', [[BYTES, '{"a":1}']], [[TEXT, '{"a":1}']], [`${FIELD}1 data (bytes)`]],
  ['an empty one', [[TEXT, '']], [[BYTES, '']], [`${FIELD}1 data (bytes)`]],
  [
    'the second of two',
    [
      [TEXT, 'x'],
      [TEXT, 'y'],
    ],
    [
      [TEXT, 'x'],
      [BYTES, 'y'],
    ],
    [`${FIELD}2 data (bytes)`],
  ],
  ['another text, told once', [[TEXT, 'x']], [[BYTES, 'y']], [`${FIELD}1 data`]],
  ['the same text', [[TEXT, 'x']], [[TEXT, 'x']], []],
  ['the same bytes that are no text', [[BYTES, 'a\0']], [[BYTES, 'a\0']], []],
])
  // prettier-ignore
  test(`the kind of a message, ${name}`, async (t) => {
    const { store, visit, sent } = visits(t);
    const before = [sent('a', { messages: was }), sent('a', { messages: was })];
    const after = sent('a', { messages: now });
    assert.deepEqual(changedIn(before, after), changed);
    assert.equal(judge(before, after, { expect: 'same' }).result, changed.length ? 'fail' : 'pass');
    for (const [label, messages] of [['one', was], ['other', now]]) for (let n = 0; n < 2; n++) visit('a', { label, messages }); // prettier-ignore
    const { fields } = await harness(store).call('diff', { a: 'one', b: 'other' });
    assert.equal(fields.length, changed.length);
  });

test('diff says that it does not compare the order of requests, and only where there are two', async (t) => {
  const { store, visit } = visits(t);
  for (const [label, asked] of Object.entries({ one: 'a b', other: 'b a', alone: 'a' })) for (let n = 0; n < 2; n++) visit(asked, { label }); // prettier-ignore
  const { call } = harness(store);
  const NOT = 'the order of requests to different addresses';
  assert.ok((await call('diff', { a: 'one', b: 'other' })).not_compared.includes(NOT));
  assert.ok(!(await call('diff', { a: 'alone', b: 'alone' })).not_compared.includes(NOT));
});
