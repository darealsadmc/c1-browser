// Two groups of runs whose requests differ in one known way: `diff` must not call every field constant.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const ADDRESS = 'https://a.example/c';

async function diffOf(t, one, other) {
  const store = Store.temporary();
  t.after(() => store.remove());
  for (const [label, { url = ADDRESS, body, headers = {}, config = {}, frame, direction = 'sent' }] of Object.entries({
    one,
    other,
  }))
    for (let run = 0; run < 2; run++) {
      const instance = store.insert('instances', { label, url: ADDRESS, started: '1', ended: '2', config: JSON.stringify(config) }); // prettier-ignore
      const sent = body === undefined ? null : store.put(Buffer.from(body));
      const request = { instance, target: 't', url, method: 'POST', type: 'XHR', req_headers: JSON.stringify(headers), req_body: sent }; // prettier-ignore
      if (frame) store.insert('frames', { instance, url, direction, opcode: 1, body: store.put(Buffer.from(frame)) }); // prettier-ignore
      store.insert('requests', { ...request, status: 200 });
    }
  return harness(store).call('diff', { a: 'one', b: 'other' });
}
const kindsOf = async (...all) => (await diffOf(...all)).fields.map((f) => f.kind);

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
  ['the address of a socket', { url: 'wss://a.example/one' }, { url: 'wss://a.example/two' }],
  ['a data: address', { url: 'data:text/plain,a' }, { url: 'data:text/plain,b' }],
  ['a long data: address', { url: `data:text/plain,${'x'.repeat(5000)}1` }, { url: `data:text/plain,${'x'.repeat(5000)}2` }], // prettier-ignore
  ['the case of a header', { headers: { 'X-Id': '1' } }, { headers: { 'x-id': '1' } }],
  ['the order of headers', { headers: { b: '1', a: '2' }, config: { recorded: true } }, { headers: { a: '2', b: '1' }, config: { recorded: true } }], // prettier-ignore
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

test('where the order of headers was not recorded, the answer says so and does not guess', async (t) => {
  const [one, other] = [{ headers: { b: '1', a: '2' } }, { headers: { a: '2', b: '1' } }];
  const unknown = await diffOf(t, one, other);
  assert.deepEqual([unknown.fields, unknown.not_compared], [[], ['the order of headers, which was not recorded']]);
  const config = { recorded: true };
  assert.equal((await diffOf(t, { ...one, config }, { ...one, config })).not_compared, undefined);
  const socket = { url: 'wss://a.example/', config };
  const framed = (direction) => diffOf(t, { ...socket, frame: 'a', direction }, { ...socket, frame: 'b', direction });
  const [sent, received] = [await framed('sent'), await framed('received')];
  assert.deepEqual([sent.fields.length, sent.not_compared], [1, undefined], 'what the page sent is compared');
  assert.deepEqual(received.fields, []);
  assert.deepEqual(received.not_compared, ['the messages of sockets that the page received']);
});

test('a blob: address is a random number, so another one is no difference', async (t) => {
  const [one, other] = ['1111', '2222'].map((id) => ({ url: `blob:https://a.example/${id}` }));
  assert.deepEqual(await kindsOf(t, one, other), []);
});
