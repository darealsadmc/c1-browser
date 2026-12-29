// Lists of which only the first part is compared: a difference behind that part may not be told as "the same".
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { judged, rulesOf } from '../src/code-check.js';
import { tryOnRecorded } from '../src/recorded-result.js';
import { Ref } from '../src/shadow.js';
import { MOST_NAMES, compare, summary } from '../src/visits.js';
import { compareModules } from '../src/wasm-compare.js';
import { readModule } from '../src/wasm-module.js';
import { desk } from './desk.js';
import { Site } from './shop.js';
import { buildModule } from './wasm-build.js';

const reads = (names) => names.map((name) => ({ kind: 'take', group: 'Screen', name }));
const many = Array.from({ length: MOST_NAMES + 50 }, (_, i) => `Api.a${String(i).padStart(3, '0')}`);

test('a new name on a page with few names is told', () => {
  const change = compare(summary(reads(['Api.a']), [], 1), summary(reads(['Api.a', 'Navigator.webdriver']), [], 2));
  assert.deepEqual([change.same, change.readings.added], [false, ['Navigator.webdriver']]);
});

test('a new name behind the limit is not told as the same', () => {
  const change = compare(summary(reads(many), [], 1), summary(reads([...many, 'Navigator.webdriver']), [], 2));
  assert.equal(change.same, false);
  assert.deepEqual([change.others, change.readings], [['readings'], { added: [], gone: [] }]);
});

test('a name that is still there is not told as gone', () => {
  const change = compare(summary(reads(many), [], 1), summary(reads(['Aa.first', ...many]), [], 2));
  assert.deepEqual(change.readings, { added: ['Aa.first'], gone: [] });
  assert.equal(change.others, undefined, 'all others are the same ones');
});

test('of long lists it is told whether they are the same, whatever is kept of them', () => {
  const change = (a, b) => compare(...[a, b].map((names, at) => summary(reads(names), [], at)));
  assert.ok(change(many, many.toReversed()).same);
  assert.deepEqual(change(many, many.with(-1, 'Api.b')).others, ['readings']);
  const gone = change(many, many.slice(5)).readings;
  assert.deepEqual(gone, { added: [], gone: many.slice(0, 5) });
  assert.deepEqual(change(many.slice(0, 10), many).readings, { added: many.slice(10, MOST_NAMES), gone: [] });
  const scripts = (text) => many.map((name, n) => [`https://a.example/${name}.js`, n === 440 ? text : 'aa']);
  const [a, b] = ['bb', 'cc'].map((text) => summary([], scripts(text), 1));
  assert.deepEqual([compare(a, a).same, compare(a, b).others], [true, ['scripts']]);
});

// A run that gave `list`, and a program that gives `made`.
async function verdictOf(list, made) {
  const aside = list.map((v, i) => [`7.${i}`, v]);
  const lifted = { steps: [{ at: 1, run: 0, stretches: [{ reads: [], effects: [], aside, calls: [] }] }] };
  const code = `function vm() { return ${JSON.stringify(made)}; }`;
  const { verdict } = await tryOnRecorded(
    { code, params: [], initial: { cells: new Map() } },
    { ...lifted, globals: new Map() },
    { index: 0, from: 0, until: 9, gave: new Ref(7, 'Array', String(list.length)), outputs: new Map() },
    async (source) => JSON.parse(vm.runInNewContext(source)),
  );
  return verdict;
}
const numbers = (n) => Array.from({ length: n }, (_, i) => i % 251);

test('a program that gives another list is not told as the same', async () => {
  assert.equal(await verdictOf(numbers(3000), numbers(3000)), 'same');
  assert.equal(await verdictOf(numbers(3000), numbers(3000).with(10, 999)), 'other');
});

for (const [name, made] of Object.entries({
  'another entry at 2,500': numbers(3000).with(2500, 999),
  'a list that ends at 2,000': numbers(2000),
  'a list with five more': numbers(3005),
}))
  test(`a program that gives ${name} is not told as the same`, { todo: 'VM decompiler' }, async () => {
    assert.notEqual(await verdictOf(numbers(3000), made), 'same');
  });

// What check_code says of an answer with the fields `now`, when three with the fields `kept` were there before.
function fieldsWrong(kept, now) {
  const value = JSON.stringify(now);
  return judged('x'.repeat(50), { first: { value }, again: { value } }, rulesOf([kept, kept, kept]))?.field;
}
const fields = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, i]));
const without = (all, name) => Object.fromEntries(Object.entries(all).filter(([own]) => own !== name));

test('a lost field is told among a hundred, and new ones in front are no fault', () => {
  assert.equal(fieldsWrong(fields(100), without(fields(100), 'f90')), 'f90');
  assert.equal(fieldsWrong(fields(100), { first: 1, ...fields(100) }), undefined);
});

test('a lost field is told among three hundred', { todo: 'Check code that an agent proposes' }, () => {
  assert.equal(fieldsWrong(fields(300), without(fields(300), 'f290')), 'f290');
});

test('a new field in front of 300 takes none away', { todo: 'Check code that an agent proposes' }, () => {
  assert.equal(fieldsWrong(fields(300), { first: 1, ...fields(300) }), undefined);
});

// A function that reads a table of 8,192 bytes, in two builds of which one byte of the table is another.
function stateWithOther(at) {
  const [before, after] = [-1, at].map((other) => {
    const table = Uint8Array.from({ length: 8192 }, (_, i) => (i === other ? 200 : i % 100));
    const code =
      'local.get 0; i32.load8_u offset=2048; i32.const 13; i32.mul; i32.const 5; i32.rotl; local.get 0; i32.add';
    const look = { name: 'look', params: 'i32', results: 'i32', code };
    return readModule(buildModule({ memory: 1, data: [[2048, table]], functions: [look] }));
  });
  return compareModules(before, after).pairs[0].state;
}

test('a function whose table is another one is not the same', () => {
  assert.equal(stateWithOther(-1), 'same');
  assert.equal(stateWithOther(4000), 'changed');
});

test('nor when the other byte is behind the first 4,096', { todo: 'Readable WASM functions' }, () => {
  assert.notEqual(stateWithOther(5000), 'same');
});

// A page sends a reading over a data channel and `more` other messages behind it.
async function sentFirst(t, more) {
  const { call, file } = desk(t);
  const site = new Site();
  const line = site.script('https://a.example/a.js', 'function f(){}\nfunction g(){}');
  site.read(line(1), 'Navigator', 'get userAgent', 'Agent-of-the-page/91.7');
  const others = Array.from({ length: more }, (_, i) => `ping ${i}`);
  for (const text of ['first Agent-of-the-page/91.7', ...others]) {
    const value = Buffer.from(text);
    site.add('PeerData', { channel: 1, name: 'chat', type: 2, flags: 1, value, total: value.length, stack: line(2) });
  }
  const recording = file('a.c1rec', site.end());
  const { event } = (await call('events', { recording, kind: 'send' })).events[0];
  const holds = (await call('follow', { recording, event })).holds.total;
  return { holds, messages: (await call('request', { recording, event })).messages.total };
}

test('a reading in the first message of a data channel is found', async (t) => {
  assert.deepEqual(await sentFirst(t, 1500), { holds: 1, messages: 1501 });
});

test('also with 2,100 messages behind it', { todo: 'Where a reading ends up' }, async (t) => {
  assert.deepEqual(await sentFirst(t, 2100), { holds: 1, messages: 2101 });
});
