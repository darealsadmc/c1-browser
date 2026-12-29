// `events` lists what a session did in order. Page processes write their records in pieces, so what one of them did can
// stand behind later work of another.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { eventsOf } from '../src/overview.js';
import { Recording } from './write-recording.js';

function twoProcesses() {
  const r = new Recording();
  r.add('PartBegin', { value: 1_800_000_000_000, count: 1 }, { process: 0, stream: 0, at: 0 });
  const page = (process, url) => {
    const where = { process, stream: 1 };
    r.add('StreamBegin', { type: 'page' }, { ...where, realm: 0, at: 1 });
    r.add('RealmBegin', { url, frame: `F${process}`, top: `F${process}` }, { ...where, at: 2 });
    return (name, at) => {
      const read = { api: 'Screen', name: `get ${name}`, value: 1, valueKind: 'number', count: 1, total: 1, stack: [] };
      r.add('ApiCall', read, { ...where, at });
    };
  };
  const [first, second] = [page(7, 'https://a.example/'), page(9, 'https://b.example/')];
  second('height', 200);
  first('width', 100);
  return r.bytes;
}
const order = async (call, where) => (await call('events', where)).events.map((e) => e.what.split(' ')[1]);

test('of a saved session', async (t) => {
  const { call, file, save } = desk(t);
  const id = save(file('a.c1rec', twoProcesses()));
  assert.deepEqual(await order(call, { id }), ['Screen.width', 'Screen.height']);
});
test('of a recording that is not saved', async (t) => {
  const { call, file } = desk(t);
  const recording = file('a.c1rec', twoProcesses());
  assert.deepEqual(await order(call, { recording }), ['Screen.width', 'Screen.height']);
});

test('going on by number gives every event once, in order', async (t) => {
  const { call, file } = desk(t);
  const recording = file('a.c1rec', twoProcesses());
  const all = [];
  for (let after = 0; ;) {
    const { events, more } = await call('events', { recording, limit: 1, after });
    all.push(...events.map((e) => e.what.split(' ')[1]));
    if (!more) break;
    after = Number(/\d+/.exec(more)[0]);
  }
  assert.deepEqual(all, ['Screen.width', 'Screen.height']);
});

test('in the open browser one that arrives late is still told', () => {
  const event = (id, at) => ({ event: id, at, kind: 'take', name: `Screen.n${id}`, how: 'read', count: 1 });
  const items = [event(1, 200), event(2, 300)];
  const book = { pages: [], started: 0, items, isLive: true };
  const ids = (o) => eventsOf(book, o).events.map((e) => e.plain.event);
  assert.deepEqual(ids({}), [1, 2]);
  items.push(event(3, 100), event(4, 50));
  assert.deepEqual(ids({ after: 2 }), [4, 3]);
  assert.deepEqual(eventsOf(book, { limit: 3 }).more, 'after: 3');
  assert.deepEqual([ids({ limit: 3 }), ids({ limit: 3, after: 3 })], [[3, 1, 2], [4]]); // prettier-ignore
});
