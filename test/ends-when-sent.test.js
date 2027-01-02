// A replay for one request need not wait until the page rests: many a page has a timer and never does (#168).
import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';
import { orderUntil, runNotes, sentAgain, soFar } from '../src/trace-run.js';

const url = 'https://shop.example/in';
function room(t) {
  const store = Store.temporary();
  t.after(() => store.remove());
  const instance = store.insert('instances', { label: '', url, started: '' });
  const add = (body, more = {}) =>
    store.insert('requests', {
      instance,
      url,
      method: 'POST',
      initiator: '{"type":"script"}',
      ...(body && { req_body: store.put(Buffer.from(body)) }),
      ...more,
    });
  return { store, instance, add };
}

test('only the same bytes to the same address count as sent again', (t) => {
  const { store, instance, add } = room(t);
  const again = sentAgain(store, { url: `${url}#x`, method: 'POST', body: Buffer.from('one') }, 0);
  add('two');
  add(null); // Its body can come a moment later
  add('one', { url: `${url}/more` });
  add('one', { method: 'PUT' });
  assert.equal(again.enough(instance), false);
  assert.equal(again.isMet, false);
  add('one');
  assert.equal(again.enough(instance), true);
  assert.equal(again.isMet, true);
});

test('without a body it is the request of a script, not the picture with the same address', (t) => {
  const { store, instance, add } = room(t);
  const again = sentAgain(store, { url, method: 'GET' }, 0);
  add(null, { method: 'GET', initiator: '{"type":"parser"}' });
  assert.equal(again.enough(instance), false);
  add(null, { method: 'GET' });
  assert.equal(again.enough(instance), true);
});

test('a request without a body is not the one with a body to the same address', (t) => {
  const { store, instance, add } = room(t);
  const again = sentAgain(store, { url, method: 'POST' }, 0);
  const early = add(null);
  assert.equal(again.enough(instance), true);
  store.update('requests', early, { req_body: store.put(Buffer.from('one')) }); // Its body was only not known yet
  assert.equal(again.enough(instance), false);
  add(null);
  assert.equal(again.enough(instance), true);
});

test('as many like it have to come as the page sent before', (t) => {
  const { store, instance, add } = room(t);
  const again = sentAgain(store, { url, method: 'POST', body: Buffer.from('one'), times: 2 }, 0);
  add('one');
  add('two');
  assert.equal(again.enough(instance), false);
  add('one');
  assert.equal(again.enough(instance), true);
  assert.equal(again.place, 3);
});

test('the replay goes on for a moment after it', (t) => {
  const { store, instance, add } = room(t);
  const again = sentAgain(store, { url, method: 'POST', body: Buffer.from('one') }, 60_000);
  add('one');
  assert.equal(again.enough(instance), false);
  assert.equal(again.isMet, true);
});

test('another order counts up to the request, and no answer that came later than in the recording', () => {
  const record = (kind, fields, time = 0) => ({ process: 1, stream: 1, sequence: 0, time, realm: 1, kind, fields });
  const turns = (...list) => Buffer.from(list.flatMap(([cause, after]) => [cause, 1, after])); // In microseconds
  const replay = (...list) => [
    record('StreamBegin', { type: 'page' }),
    record('RealmBegin', { url: 'https://shop.example/' }),
    record('Cause', { task: 1, type: 1, name: 'setTimeout' }),
    record('Cause', { task: 2, type: 1, name: 'setInterval' }),
    record('RequestStart', { url: 'https://shop.example/picture' }, 20_000),
    record('RequestStart', { url }, 30_000),
    record('RequestStart', { url: `${url}#x` }, 90_000),
    record('Turns', { offset: 0, value: turns(...list) }),
  ];
  const recorded = [
    {
      url: 'https://shop.example/',
      path: '',
      worker: false,
      turns: [
        ['task setTimeout', 1],
        ['answered Window.fetch', 1],
        ['task setInterval', 1],
      ],
    },
  ];
  const went = (place, ...list) => orderUntil(recorded, replay(...list), { url, place })[0];
  assert.equal(went(1, [1, 25], [2, 15]).got, undefined, 'the timer came after the request');
  assert.match(went(2, [1, 25], [2, 15]).got, /setInterval/, 'and before the second one like it');
  assert.match(went(1, [2, 5], [1, 15]).got, /setInterval/, 'what was first before the request still counts');
  assert.equal(orderUntil(recorded, [], { url, place: 1 }), undefined);
});

test('what such a replay did not come to is no difference, but another answer is', () => {
  const report = { able: true, same: false, real: 0, left: 5, first: undefined, problems: [], order: [] };
  assert.equal(soFar(report).same, true);
  assert.equal(soFar({ ...report, real: 1 }).same, false);
  assert.equal(soFar({ ...report, first: { why: 'x' } }).same, false);
  assert.equal(soFar({ able: false }).able, false);
  assert.equal(soFar(undefined), undefined);
});

test('a replay that its limit ended says so', () => {
  assert.match(runNotes({ late: 120 }).join(), /ended after 120 seconds, while the page was still at work/);
  assert.deepEqual(runNotes({ isCut: true }), [], 'one that ended because it was enough has nothing to say');
});
