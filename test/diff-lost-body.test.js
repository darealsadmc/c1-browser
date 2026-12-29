// A capture that could not get the body of a request writes a gap. `diff` compares such runs, and must not call them
// the same without a word about it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

test('diff says that a body it compares was never recorded', async (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const url = 'https://a.example/c';
  for (const label of ['one', 'one', 'other', 'other']) {
    const instance = store.insert('instances', { label, url, started: '1', ended: '2', config: '{}' });
    const request = { instance, target: 't', url, method: 'POST', type: 'XHR', status: 200 };
    store.insert('requests', { ...request, req_headers: '{"content-length":"10"}' });
    store.insert('gaps', { instance, what: 'request-body', detail: 'No post data available for the request' });
  }
  const answer = await harness(store).call('diff', { a: 'one', b: 'other' });
  assert.match(JSON.stringify(answer), /body|gap/, JSON.stringify(answer));
});

// Runs of one request each: a body, or null for one that was lost.
const compared = async (t, groups, { headers = '{}', method = 'POST', gap = true, all = true } = {}) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const url = 'https://a.example/c';
  for (const [label, bodies] of Object.entries(groups))
    for (const body of bodies) {
      const instance = store.insert('instances', { label, url, started: '1', ended: '2', config: '{}' });
      const request = { instance, target: 't', url, method, type: 'XHR', status: 200, req_headers: headers };
      store.insert('requests', { ...request, ...(body && { req_body: store.put(Buffer.from(body)) }) });
      if (!body && gap) store.insert('gaps', { instance, what: 'request-body', detail: 'No post data available' });
    }
  const answer = await harness(store).call('diff', { a: 'one', b: 'other', all });
  const inBody = answer.fields.filter((f) => / body/.test(f.field));
  const kinds = Object.fromEntries(inBody.map(({ field, kind, values }) => [field.split(' body')[1], [kind, values]]));
  return { kinds, not_compared: answer.not_compared };
};
const LOST = (n) => `the body of ${n === 1 ? '1 request' : `${n} requests`}, which was not recorded`;

test('a field is not absent in a run whose body was lost', async (t) => {
  const { kinds, not_compared: missed } = await compared(t, {
    one: ['{"a":1,"b":1}', '{"a":1,"b":1}', null],
    other: ['{"a":1,"b":2}', '{"a":1,"b":2}'],
  });
  assert.deepEqual(kinds, { '(json).a': ['constant', [['1'], ['1']]], '(json).b': ['machine', [['1'], ['2']]] });
  assert.ok(missed.includes(LOST(1)), missed.join());
});

test('one known run of a group is not enough to blame the machine', async (t) => {
  const { kinds } = await compared(t, { one: ['{"b":1}', null], other: ['{"b":2}', '{"b":2}'] });
  assert.equal(kinds['(json).b'][0], 'unknown');
});

test('a group without any body leaves the fields of the other one open', async (t) => {
  const { kinds } = await compared(t, { one: [null, null], other: ['{"b":2}', '{"b":2}'] });
  assert.deepEqual(kinds['(json).b'], ['unknown', [[], ['2']]]);
});

test('a size without a body tells of a lost one, and a size of 0 of none', async (t) => {
  const runs = { one: [null, null], other: [null, null] };
  const missed = async (options) => (await compared(t, runs, options)).not_compared.filter((s) => /the body/.test(s));
  assert.deepEqual(await missed({ gap: false, headers: '{"Content-Length":"12"}' }), [LOST(4)]);
  assert.deepEqual(await missed({ headers: '{"content-length":"0"}' }), []);
  assert.deepEqual(await missed({ gap: false }), []);
  assert.deepEqual(await missed({ method: 'GET' }), []);
});
