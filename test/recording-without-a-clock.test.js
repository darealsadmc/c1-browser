// Recordings from before the record PartBegin do not say when they were made. Saved ones still have times that count
// from their first record, in order.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Recording } from './write-recording.js';

function withoutClock() {
  const r = new Recording();
  r.add('StreamBegin', { type: 'page' }, { realm: 0, at: 5_000_000 });
  r.add('RealmBegin', { url: 'https://a.example/', frame: 'F', top: 'F' }, { at: 5_000_000 });
  const read = (name) => ({
    api: 'Screen',
    name: `get ${name}`,
    value: 1,
    valueKind: 'number',
    count: 1,
    total: 1,
    stack: [],
  });
  r.add('ApiCall', read('height'), { process: 9, at: 5_000_300 });
  r.add('ApiCall', read('width'), { at: 5_000_100 });
  return r.bytes;
}

test('its events count from the first record', async (t) => {
  const { call, file, save, store } = desk(t);
  const id = save(file('old.c1rec', withoutClock()));
  const { events } = await call('events', { id });
  assert.deepEqual(events.map((e) => [e.what.split(' ')[1], e.ms]), [['Screen.width', 100], ['Screen.height', 300]]); // prettier-ignore
  const { gaps } = await call('overview', { id });
  assert.match(JSON.stringify(gaps), /does not say when it was made/);
  const { started, ended } = store.instance(id);
  assert.equal(Date.parse(ended) - Date.parse(started), 300);
});

test('one that was saved before says that its times are wrong', async (t) => {
  const { call, file, save, store } = desk(t);
  const id = save(file('old.c1rec', withoutClock()));
  const said = async (verb) => JSON.stringify((await call(verb, { id })).gaps);
  assert.doesNotMatch(await said('overview'), /saved without times/);
  store.update('instances', id, { ended: new Date(0).toISOString() }); // As it was written then
  assert.match(await said('overview'), /saved without times/);
  assert.match(await said('show'), /saved without times/);
});
