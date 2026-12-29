// Which recorded results a changed replay was given although the page had put something else in. The replays are made
// up here, so each case is exactly one thing.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ANSWER } from '../src/answers.js';
import { judge, notKnown, workedOut } from '../src/experiment.js';
import { letReal, readBack } from '../src/read-back.js';

const latin = (text) => ({ kind: ANSWER.latin1, text: Buffer.from(text) });
const CORES = 'Navigator.get hardwareConcurrency';

// `steps`: [api, input, { call, key, total }] in the order they happened. `given`: API -> how many recorded answers.
function run(steps, given) {
  const calls = steps.map(([api, input, more], i) => ({ api, input: String(input), page: 1, time: i + 1, ...more }));
  const apis = Object.entries(given).map(([api, count]) => [
    api,
    [{ api, first: 0, count, real: false, ...latin('x') }],
  ]);
  return { calls, realms: [{ tape: 1, apis: new Map(apis) }] };
}
const told = (before, now, change = { api: CORES }) =>
  readBack(before, now, change).map((r) => [r.name, r.call, r.count, r.because]);

test('what was encrypted otherwise is told apart from what was not', () => {
  const steps = (text) => [
    ['SubtleCrypto.encrypt', 'early', { total: 1 }],
    [CORES, '', { call: 0 }],
    ['SubtleCrypto.encrypt', 'always', { total: 2 }],
    ['SubtleCrypto.encrypt', text, { total: 3 }],
  ];
  const given = Object.fromEntries([0, 1, 2].map((n) => [`SubtleCrypto.encrypt result ${n}`, 1]));
  // The key of the second is not recorded, and the first was over before the change.
  assert.deepEqual(told(run(steps('8'), given), run(steps('3'), given)), [
    ['SubtleCrypto.encrypt result 1', 1, 1, 'hidden'],
    ['SubtleCrypto.encrypt result 2', 2, 1, 'input'],
  ]);
  // When it is the code that changed, only what was seen counts.
  assert.deepEqual(told(run(steps('8'), given), run(steps('8'), given), null), []);
});

test('storage: only what was written otherwise, and what came before is certain', () => {
  const steps = (v) => [
    ['Storage.getItem', 'l', { call: 0, key: 'l' }],
    [CORES, '', { call: 0 }],
    ['Storage.setItem', `l=${v}`, { key: 'l' }],
    ['Storage.setItem', 'theme=dark', { key: 'theme' }],
    ['Storage.getItem', 'l', { call: 1, key: 'l' }],
    ['Storage.getItem', 'theme', { call: 2, key: 'theme' }],
  ];
  const given = { 'Storage.getItem': 3 };
  assert.deepEqual(told(run(steps(8), given), run(steps(3), given)), [
    ['Storage.getItem', 1, 1, 'input'],
    ['Storage.getItem', 2, 1, 'hidden'],
  ]);
});

test('a cookie that is written once more or no longer counts too', () => {
  const asks = [['Document.get cookie', '', { call: 0 }]];
  const start = [[CORES, '', { call: 0 }]];
  const cookie = ['document.cookie', 'c=1'];
  const given = { 'Document.get cookie': 1 };
  const [without, once] = [run([...start, ...asks], given), run([...start, cookie, ...asks], given)];
  const expected = [['Document.get cookie', 0, 1, 'input']];
  assert.deepEqual(told(without, once), expected);
  assert.deepEqual(told(once, without), expected);
  assert.deepEqual(told(once, once), []);
});

test('what this browser answered itself and what only depends on the computer is left out', () => {
  const now = run([[CORES, '', { call: 0 }]], { 'HTMLElement.get offsetWidth': 2, 'Screen.get width': 1 });
  assert.deepEqual(told(now, now), [['HTMLElement.get offsetWidth', 0, 2, 'hidden']]);
  now.realms[0].apis.get('HTMLElement.get offsetWidth')[0].real = true;
  assert.deepEqual(told(now, now), []);
});

test('from the first doubtful call on the browser answers', () => {
  const realm = {};
  const found = [
    { page: 1, api: 'Storage.getItem', call: 3 },
    { page: 1, api: 'Storage.getItem', call: 1 },
    { page: 1, api: 'SubtleCrypto.encrypt', call: 1 },
  ];
  const change = letReal(found, [realm]);
  const place = { line: 1 };
  const parts = (run) => [change({ place, ...latin('4'), ...run }, realm)].flat();
  assert.deepEqual(
    parts({ api: 'Storage.getItem', first: 0, count: 4 }).map((p) => [p.first, p.count, p.kind, p.place]),
    [
      [0, 1, ANSWER.latin1, place],
      [1, 3, ANSWER.notKept, undefined],
    ],
  );
  const kindOf = (api) => parts({ api, first: 0, count: 1 })[0].kind;
  assert.equal(kindOf('SubtleCrypto.encrypt result 0'), ANSWER.latin1);
  assert.equal(kindOf('SubtleCrypto.encrypt result 4'), ANSWER.notKept);
  assert.equal(kindOf('Screen.get width'), ANSWER.latin1);
});

// Runs that are made up: `real` and `other` are what the page sends when the browser works out the results.
async function open(sent, { real, other }, limit) {
  const given = { 'Document.get cookie': 1 };
  const steps = (v) => [[CORES, '', { call: 0 }], ['document.cookie', v], ['Document.get cookie', '', { call: 0 }]]; // prettier-ignore
  const made = (v, fields, isReal) => {
    const inputs = run(steps(v), given);
    if (isReal) inputs.realms[0].apis.get('Document.get cookie')[0].real = true;
    return { sent: fields, inputs, report: { able: true }, change: { api: CORES }, asked: new Map() };
  };
  const asked = [];
  const again = async (asks, _, found) => {
    asked.push([!!asks, found.length]);
    return asks ? made('c=3', real, true) : made('c=8', other, true);
  };
  const out = await workedOut(again, {}, made('c=8', sent), made('c=3', { ...sent, plain: '3' }), sent, { limit });
  return { asked, sent: out.sent, unsure: out.unsure, ...(out.missing && { missing: out.missing }) };
}

test('what the browser works out anew is known when it does so with nothing changed too', async () => {
  const sent = { plain: '8', cookie: 'c=8', other: 'x' };
  const got = await open(sent, { real: { plain: '3', cookie: 'c=3', other: 'x' }, other: sent });
  assert.deepEqual(got, {
    asked: [
      [false, 1],
      [true, 1],
    ],
    sent: { plain: '3', cookie: 'c=3', other: 'x' },
    unsure: [],
  });
});

test('what comes out otherwise with nothing changed is not known', async () => {
  const sent = { plain: '8', closed: '1-2', other: 'x' };
  const real = { plain: '3', closed: '7-7', other: 'x' };
  const got = await open(sent, { real, other: { ...sent, closed: '5-5' } });
  assert.deepEqual([got.sent, got.unsure], [{ ...sent, plain: '3' }, ['closed']]);
});

test('with a limit of two replays it stops there and says so', async () => {
  const sent = { plain: '8', cookie: 'c=8' };
  const got = await open(sent, { real: sent, other: sent }, 2);
  assert.deepEqual([got.asked, got.unsure], [[], null]);
  assert.match(got.missing, /limit is 2/);
});

test('a field that holds such a result is never called the same', () => {
  const sent = { closed: '1-2', other: 'x' };
  const asked = (expected, unsure) => judge([sent, sent], sent, expected, unsure).result;
  assert.equal(asked({ expect: 'same' }), 'pass');
  assert.equal(asked({ expect: 'same' }, ['closed']), 'undecided');
  assert.equal(asked({ expect: 'changes' }, ['closed']), 'undecided');
  assert.equal(asked({ expect: 'same', where: 'closed' }, ['closed']), 'undecided');
  assert.equal(asked({ expect: 'same', where: 'other' }, ['closed']), 'pass');
  assert.equal(asked({ expect: 'same', where: 'other' }, null), 'undecided');
  assert.equal(asked({ expect: 'lacks', text: '1-2' }, ['closed']), 'undecided');
  // A field that did change is known to follow.
  assert.equal(judge([sent, sent], { ...sent, other: 'y' }, { expect: 'changes' }, ['closed']).result, 'pass');
  assert.equal(notKnown({ results: [] }, []), undefined);
});
