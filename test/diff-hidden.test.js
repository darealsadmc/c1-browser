// Two groups of runs whose requests differ in one known way: `diff` must not call every field constant.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const ADDRESS = 'https://a.example/c';

async function kindsOf(t, one, other) {
  const store = Store.temporary();
  t.after(() => store.remove());
  for (const [label, { url = ADDRESS, body }] of Object.entries({ one, other }))
    for (let run = 0; run < 2; run++) {
      const instance = store.insert('instances', { label, url: ADDRESS, started: '1', ended: '2', config: '{}' });
      const sent = body === undefined ? null : store.put(Buffer.from(body));
      const request = { instance, target: 't', url, method: 'POST', type: 'XHR', req_headers: '{}', req_body: sent };
      store.insert('requests', { ...request, status: 200 });
    }
  const { fields } = await harness(store).call('diff', { a: 'one', b: 'other' });
  return fields.map((f) => f.kind);
}

test('a field that differs between two groups is told', async (t) => {
  assert.deepEqual(await kindsOf(t, { body: 'a=1&b=2' }, { body: 'a=9&b=2' }), ['machine']);
});

for (const [name, one, other] of [
  ['the first of two form fields with one name', { body: 'a=1&a=2' }, { body: 'a=9&a=2' }],
  ['the first of two address fields with one name', { url: `${ADDRESS}?a=1&a=2` }, { url: `${ADDRESS}?a=9&a=2` }],
  ['a JSON name with a dot beside a nested one', { body: '{"a.b":1,"a":{"b":2}}' }, { body: '{"a.b":9,"a":{"b":2}}' }],
  ['a number and the same number as text', { body: '{"a":1}' }, { body: '{"a":"1"}' }],
  ['a number with more digits than JavaScript keeps', { body: '{"a":12345678901234567890}' }, { body: '{"a":12345678901234567891}' }], // prettier-ignore
  ['a text that says absent', {}, { body: '{"a":"<absent>"}' }],
  ['blanks in JSON', { body: '{"a":1}' }, { body: '{"a": 1}' }],
  ['how a letter was written', { url: `${ADDRESS}?a=x` }, { url: `${ADDRESS}?a=%78` }],
  ['the order of address fields', { url: `${ADDRESS}?a=1&b=2` }, { url: `${ADDRESS}?b=2&a=1` }],
  ['a name with brackets', { body: '{"a(json)":1,"a":"[2]"}' }, { body: '{"a(json)":9,"a":"[2]"}' }],
  ['the order of the names in JSON', { body: '{"a":1,"b":2}' }, { body: '{"b":2,"a":1}' }],
])
  test(`a difference in ${name} is told`, async (t) => {
    assert.notDeepEqual(await kindsOf(t, one, other), []);
  });

test('the order of names is told beside another difference, and the same requests stay constant', async (t) => {
  assert.deepEqual(await kindsOf(t, { body: '{"a":1,"b":2,"c":3}' }, { body: '{"b":2,"a":1,"c":4}' }), ['machine', 'machine']); // prettier-ignore
  assert.deepEqual(await kindsOf(t, { body: '{"a":{"b":"1"},"c":[1,"x"]}' }, { body: '{"a":{"b":"1"},"c":[1,"x"]}' }), []); // prettier-ignore
  assert.equal((await kindsOf(t, { body: '{"a":1}' }, { body: '{"a":1,"b":2}' })).length, 1);
});
