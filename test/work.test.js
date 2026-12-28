// Deep work without a browser: recordings compared, which code ran, what a test may conclude, what a note is worth.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { ANSWER } from '../src/answers.js';
import { changeTape, judge } from '../src/experiment.js';
import { makeTapes, readTapes } from '../src/tape.js';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { OpenBrowser } from './open-browser.js';
import { shop } from './shop.js';

// Nothing a page wrote is outside its marks, and no name of ours is taken for a page's.
function clean(answer) {
  assert.deepEqual(
    outside(answer).filter((s) => s.includes(CANARY)),
    [],
  );
  assert.deepEqual(unknownFields(answer), []);
  return answer;
}

test('two recordings side by side: only what differs, with the numbers to look further', async (t) => {
  const { call, save, file } = desk(t, { typed: true, mask: true });
  const extra = (site, at) => {
    site.read(at(5), 'Navigator', 'get webdriver', false);
    site.request(at(4), 'https://new.example/ping?x=1');
    site.cookie(at(1), `${CANARY}=1; path=/`);
  };
  const a = String(save(file('a.c1rec', shop({ words: CANARY }))));
  const b = String(save(file('b.c1rec', shop({ words: CANARY, width: 1280, extra }))));
  const same = clean(await call('compare', { a, b: a }));
  for (const list of [same.reads, same.requests, same.stores, same.scripts])
    assert.deepEqual([list.only_in_a.total, list.only_in_b.total], [0, 0]);
  const both = clean(await call('compare', { a, b }));
  assert.deepEqual(
    both.reads.only_in_b.items.map((r) => r.api),
    ['Navigator.webdriver'],
  );
  assert.equal(both.reads.only_in_a.total, 0);
  const [width] = both.reads.other_values.items;
  assert.deepEqual([width.api, width.data.values], ['Screen.width', ['1920', '1280']]);
  assert.match(JSON.stringify(both.requests.only_in_b.items), /GET new\.example\/ping/);
  assert.equal(both.stores.only_in_b.total, 1);
  assert.equal(
    (await call('why', { event: both.reads.only_in_b.items[0].event })).evidence,
    'seen live: a page really did this on the network',
  );
  await assert.rejects(call('compare', { a, b, page_a: 9 }), /no page 9/);
});

const SOURCE = `function used(a){if(a){return 1}else{return ${JSON.stringify(CANARY)}}}/* ${CANARY} */function never(){return 2}used(1);used(2)`;
function counted(t) {
  const all = desk(t, { typed: true, mask: true });
  const hash = all.store.put(Buffer.from(SOURCE));
  const at = (text) => SOURCE.indexOf(text);
  const [from, to] = [0, at('/*')];
  const functions = (times) => [
    ['', 0, SOURCE.length, 1, []],
    ['used', from, to, times, times ? [[at('else') + 4, to - 1, 0]] : []],
    ['never', at('function never'), at('used(1)'), 0, []],
  ];
  const id = all.store.insert('instances', {
    label: 'x',
    url: 'https://a.example/',
    started: new Date().toISOString(),
    config: '{}',
  });
  const script = all.store.insert('scripts', {
    instance: id,
    url: `https://a.example/${CANARY}.js`,
    kind: 'url',
    hash,
  });
  const set = (list) =>
    all.store.update('instances', id, {
      config: JSON.stringify({ functions: all.store.put(Buffer.from(JSON.stringify(list))) }),
    });
  return { ...all, id, script, set, hash, functions };
}

test('which functions ran, which never did, and one of them to read', async (t) => {
  const { call, id, script, set, hash, functions } = counted(t);
  await assert.rejects(call('code', { id }), /without counting functions.*replay/);
  // Once in the page and once in a worker that never used it.
  set([
    { url: 'https://a.example/x.js', hash, functions: functions(2) },
    { url: 'https://a.example/x.js', hash, functions: functions(0) },
  ]);
  const {
    scripts: [row],
  } = clean(await call('code', { id }));
  assert.deepEqual([row.script, row.functions, row.ran, row.never], [script, 2, 1, 1]);
  assert.ok(row.ran_length > 0 && row.ran_length < SOURCE.length);
  const never = clean(await call('code', { id, script, show: 'never' }));
  assert.deepEqual(
    never.functions.map((f) => [f.data.name, f.times]),
    [['never', 0]],
  );
  const { functions: ran } = clean(await call('code', { id, script }));
  const used = ran.find((f) => f.data.name === 'used');
  assert.deepEqual([used.times, used.parts_never_run], [2, 1]);
  const read = clean(await call('code', { id, script, function: used.function }));
  assert.equal(read.readable, true);
  assert.match(read.data.data, /if \(a\) \{\n\s+return 1;/);
  assert.match(read.never_ran[0].data.data, /return/);
});

const text = (s) => ({ kind: ANSWER.latin1, text: Buffer.from(s, 'latin1') });
const realm = {
  worker: false,
  url: 'https://a.example/',
  apis: new Map([
    [
      'Navigator.get hardwareConcurrency',
      [{ api: 'Navigator.get hardwareConcurrency', first: 0, count: 3, real: false, kind: ANSWER.number, number: 8 }],
    ],
    [
      'Navigator.get userAgent',
      [{ api: 'Navigator.get userAgent', first: 0, count: 1, real: false, ...text('Example') }],
    ],
  ]),
};

test('one answer of a recording is changed and nothing else', () => {
  const tape = makeTapes([realm]);
  const { tape: changed, api, times } = changeTape(tape, { api: 'navigator.hardwareConcurrency', value: '3' });
  assert.deepEqual([api, times], ['Navigator.get hardwareConcurrency', 3]);
  const [{ apis }] = readTapes(changed);
  assert.equal(apis.get('Navigator.get hardwareConcurrency')[0].number, 3);
  assert.equal(apis.get('Navigator.get userAgent')[0].text.toString(), 'Example');
  assert.throws(() => changeTape(tape, { api: 'Navigator.hardwareConcurrency', value: 'many' }), /only numbers/);
  assert.throws(
    () => changeTape(tape, { api: 'Window.userAgent', value: 'x' }),
    /never asked Window.userAgent; it asked Navigator.get userAgent/,
  );
});

test('a test only concludes what its control allows', () => {
  const steady = { 'POST a body.h': '1', 'POST a body.t': '5' };
  const before = [steady, { ...steady }];
  const other = { ...steady, 'POST a body.h': '2' };
  const says = (runs, after, asked) => judge(runs, after, asked).result;
  assert.equal(says(before, other, { expect: 'changes' }), 'pass');
  assert.equal(says(before, other, { expect: 'same' }), 'fail');
  assert.equal(says(before, other, { expect: 'same', where: 'body.t' }), 'pass');
  assert.equal(says(before, steady, { expect: 'changes' }), 'fail');
  assert.equal(says(before, steady, { expect: 'changes', where: 'nowhere' }), 'undecided');
  const moving = [steady, { ...steady, 'POST a body.h': '9' }];
  assert.equal(
    says(moving, other, { expect: 'changes', where: 'body.h' }),
    'undecided',
    'it differs without the change too',
  );
  assert.equal(says(moving, { ...steady }, { expect: 'same' }), 'undecided', 'what moves by itself could hide it');
  assert.equal(says(before, other, { expect: 'contains', text: '2' }), 'pass');
  assert.equal(says(before, other, { expect: 'contains', text: '5' }), 'undecided', 'it was there before');
  assert.equal(says(before, other, { expect: 'lacks', text: '1' }), 'pass');
});

test('what a model notes is a suggestion, and only a person confirms', async (t) => {
  const { call, dir, store } = desk(t, { typed: true, mask: true });
  const browser = new OpenBrowser(path.join(dir, 'data/profile'));
  browser.write(shop({ words: CANARY }));
  const { events } = await call('events', { recording: 'live', kind: 'take' });
  const n = clean(
    await call('note', {
      target: 'shop.example',
      text: `reads the width ${CANARY}`,
      refs: [`live:${events[0].event}`],
    }),
  );
  assert.equal(n.state, 'suggestion');
  assert.match(n.seen[0].data.data, /Navigator\.userAgent/, 'what the number meant is kept in words');
  await assert.rejects(call('confirm', { id: n.id }), /Unknown verb/);
  await assert.rejects(call('note', { target: 'x', text: 'y', refs: ['live:99999'] }), /no event 99999/);

  const { harness } = await import('../src/verbs.js');
  const person = harness(store);
  assert.equal((await person.call('confirm', { id: n.id })).state, 'confirmed');
  assert.equal((await call('notebook', { target: 'shop.example', state: 'confirmed' })).length, 1);
  const revised = await call('revise', { id: n.id, text: 'something else' });
  assert.equal(revised.state, 'suggestion', 'other words are another claim');
  assert.equal(revised.seen.length, 1);
  assert.equal((await person.call('note', { target: 'x', text: 'mine' })).state, 'stated');
});
