// Standing at a call of a recorded page, against a stand-in for the replaying browser that stops as docs/STEPPING.md
// says.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ANSWER } from '../src/answers.js';
import { HeldBack } from '../src/held-back.js';
import { stepVerbs } from '../src/step-verbs.js';
import { Store } from '../src/store.js';
import { makeTapes } from '../src/tape.js';
import { render } from '../src/untrusted.js';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { Recording } from './write-recording.js';

const PID = 7;
const number = (first, count, n) => ({
  first,
  count,
  kind: ANSWER.number,
  number: n,
  place: { script: 1, line: 2, column: 5 },
});
const text = (first, value) => ({ first, count: 1, kind: ANSWER.latin1, text: Buffer.from(value) });
// What the page asked, in its order.
const ORDER = [
  ['Navigator.language', 0],
  ['Date.now', 0],
  ['Date.now', 1],
  ['Navigator.userAgent', 0],
  ['Date.now', 2],
].map(([api, call]) => ({ tape: 1, api, call }));

function standIn(log) {
  return async (_store, _id, { stop, visible }) => {
    const recording = new Recording();
    let sent = 0;
    let task = 0;
    let now = -1;
    const page = { process: PID };
    recording.add('StreamBegin', { type: 'page' }, page);
    recording.add('RealmBegin', { url: 'https://shop.test/', frame: 'F', top: 'F' }, page);
    const halt = (at) => {
      if (at >= ORDER.length) return;
      now = at;
      const { tape, api, call } = ORDER[at];
      const [group, name] = api.split('.');
      const locals = Buffer.from(
        JSON.stringify([
          {
            fn: CANARY,
            vars: [
              ['local', 'state', '{...}', true],
              ['local', 'n', String(at)],
            ],
          },
        ]),
      );
      const reason = at ? JSON.stringify(ORDER[at - 1]) : undefined;
      recording.add(
        'Pause',
        {
          type: 1,
          task: ++task,
          api: group,
          name,
          count: tape,
          offset: call,
          reason,
          locals,
          stack: [{ script: 1, line: 2, column: 5 }],
        },
        page,
      );
    };
    const [rule] = stop;
    log.push(`run to ${rule.api} ${rule.call}${visible ? ' in a window' : ''}`);
    halt(ORDER.findIndex((p) => p.api === rule.api && p.call === rule.call));
    let left;
    return {
      closed: new Promise((r) => {
        left = r;
      }),
      read() {
        const all = recording.bytes;
        const part = all.subarray(sent);
        sent = all.length;
        return part;
      },
      async order(name, what) {
        log.push(name);
        if (name === 'look') {
          const { id, path: names } = JSON.parse(what);
          assert.deepEqual(names, [0, 'state', 'key']);
          recording.add(
            'Looked',
            {
              task: id,
              value: JSON.stringify({ kind: 'object', text: CANARY, properties: [[CANARY, '3', true]], more: 4 }),
            },
            page,
          );
          return;
        }
        assert.equal(what, PID);
        recording.add('Pause', { type: 2, task }, page);
        if (name === 'next') halt(now + 1);
      },
      async close() {
        log.push('closed');
        left();
      },
    };
  };
}

function begin(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  const store = new Store(dir);
  const tape = (url, apis) => ({
    url,
    worker: false,
    apis: new Map(Object.entries(apis).map(([api, runs]) => [api, runs.map((r) => ({ api, ...r }))])),
  });
  const bytes = makeTapes([
    tape('https://shop.test/', {
      'Navigator.language': [text(0, 'de')],
      'Date.now': [number(0, 2, 100), number(2, 1, 101)],
      'Navigator.userAgent': [text(0, 'Mozilla')],
    }),
    tape('https://frame.test/', { 'Date.now': [number(0, 1, 100)] }),
  ]);
  const id = store.insert('instances', {
    label: 'x',
    url: 'https://shop.test/',
    started: '',
    config: JSON.stringify({ tape: store.put(bytes), exact: true }),
  });
  const log = [];
  const prop = (type) => (description) => ({ type, description });
  const { verbs, end } = stepVerbs(store, {
    str: prop('string'),
    int: prop('integer'),
    flag: prop('boolean'),
    alone: (job) => job(),
    held: new HeldBack(store, () => []),
    sessionOf: (id) => store.instance(id),
    sessionWith: () => undefined,
    run: standIn(log),
  });
  t.after(async () => {
    await end();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const call = async (name, input = {}) => {
    const answer = render(await verbs[name].run(input), true);
    assert.ok(!outside(answer).some((s) => s.includes(CANARY)), `${name} keeps what the page wrote apart`);
    assert.deepEqual(unknownFields(answer), []);
    return answer;
  };
  return { id, log, call };
}

test('the calls of a recorded page are listed with their numbers', async (t) => {
  const { id, call } = begin(t);
  const { pages } = await call('calls', { id });
  assert.deepEqual(
    pages.map((p) => [p.page, p.apis[0].api, p.apis[0].calls]),
    [
      [1, 'Date.now', 3],
      [2, 'Date.now', 1],
    ],
  );
  const { calls } = await call('calls', { id, api: 'date.now', page: 1 });
  assert.deepEqual(
    calls.map((c) => [c.call, c.times, c.data.value, c.line]),
    [
      [1, 2, '100', 2],
      [3, 1, '101', 2],
    ],
  );
  await assert.rejects(call('calls', { id, api: 'Screen.width' }), /never asked/);
  // Page 2 counts its calls from 1 again
  const asked = [0, 1, 2].map((after) => call('calls', { id, api: 'Date.now', limit: 1, after }));
  const read = await Promise.all(asked);
  assert.deepEqual(
    read.map((r) => [r.total, r.calls[0].page, r.calls[0].call, r.more]),
    [
      [3, 1, 1, 'after: 1'],
      [3, 1, 3, 'after: 2'],
      [3, 2, 1, undefined],
    ],
  );
});

test('a replay stands at a call, and moves on and back', async (t) => {
  const { id, call, log } = begin(t);
  await assert.rejects(call('step', { how: 'next' }), /begin with go_to_call/);
  await assert.rejects(call('go_to_call', { id, api: 'Date.now' }), /Pages 1, 2/);
  await assert.rejects(call('go_to_call', { id, api: 'Date.now', page: 1, call: 9 }), /asked 3 times/);
  const at = await call('go_to_call', { id, api: 'Date.now', page: 1, call: 2 });
  assert.deepEqual([at.page, at.api, at.call, at.value.value], [1, 'Date.now', 2, '100']);
  assert.deepEqual(at.before, { page: 1, api: 'Date.now', call: 1 });
  assert.deepEqual(at.variables.functions[0].variables[0], {
    name: 'state',
    scope: 'local',
    value: '{...}',
    opens: true,
  });

  const inside = await call('open_variable', { path: ['state', 'key'] });
  assert.equal(inside.data.properties[0].opens, true);
  assert.equal(inside.left, 4);

  assert.equal((await call('step', { how: 'next' })).api, 'Navigator.userAgent');
  const back = await call('step', { how: 'back' });
  assert.deepEqual([back.api, back.call], ['Date.now', 2]);
  const first = await call('go_to_call', { id, api: 'Navigator.language', show: true });
  assert.equal(first.before, undefined);
  await assert.rejects(call('step', { how: 'back' }), /first recorded call/);
  await call('end_replay');
  assert.deepEqual(log, [
    'run to Date.now 1',
    'look',
    'next',
    'closed',
    'run to Date.now 1',
    'closed',
    'run to Navigator.language 0 in a window',
    'closed',
  ]);
});

test('a page that runs on without a stop is said to be running', async (t) => {
  const { id, call } = begin(t);
  await call('go_to_call', { id, api: 'Date.now', page: 1, call: 3 });
  assert.match((await call('step', { how: 'on', seconds: 1 })).note, /still running/);
  await assert.rejects(call('open_variable', { path: ['n'] }), /does not stand/);
});

test(
  'an agent does not get a cookie from the list of calls',
  { todo: 'Secrets hidden in bodies and URLs' },
  async (t) => {
    const { store, call } = desk(t, { typed: true, mask: true });
    const cookie = [{ api: 'Document.cookie', ...text(0, 'sid=a-secret-value') }];
    const tape = makeTapes([
      { url: 'https://shop.test/', worker: false, apis: new Map([['Document.cookie', cookie]]) },
    ]);
    const config = JSON.stringify({ tape: store.put(tape), exact: true });
    const id = store.insert('instances', { label: 'x', url: 'https://shop.test/', started: '', config });
    const told = await call('calls', { id, api: 'Document.cookie' });
    assert.equal(told.total, 1);
    assert.doesNotMatch(JSON.stringify(told), /a-secret-value/);
  },
);
