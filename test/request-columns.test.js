// Which fields of requests a person wants as columns, and what stands in them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { RequestColumns } = await pageModule('request-columns.js');

function memory() {
  const all = new Map();
  return { getItem: (key) => all.get(key) ?? null, setItem: (key, value) => all.set(key, value) };
}

test('a field stays a column until somebody takes it away', () => {
  const store = memory();
  const values = { data: undefined, want: (question) => asked.push(question) };
  const asked = [];
  const columns = new RequestColumns(store, values);
  columns.want({ page: 1 }, 5);
  assert.equal(asked.length, 0, 'nothing is read for nobody');
  assert.equal(columns.add('sent: $.event.type'), true);
  assert.equal(columns.add('sent:$.event.type'), true);
  assert.equal(columns.add('nothing'), false);
  columns.want({ page: 1 }, 5);
  assert.deepEqual(asked, [{ ask: 'fields', names: ['sent:$.event.type'], page: 1 }]);

  const [before] = columns.columns();
  assert.deepEqual([before.title, before.value({ id: 3 })], ['event.type', undefined]);
  values.data = { 'sent:$.event.type': [[3, 'start']] };
  const [column] = new RequestColumns(store, values).columns();
  assert.deepEqual([column.value({ id: 3 }), column.value({ id: 4 })], ['start', undefined]);
  columns.remove('sent:$.event.type');
  assert.deepEqual(new RequestColumns(store, values).names, []);
});

test('what another version wrote does no harm', () => {
  for (const text of ['{', '7', '{}', '[1,"x",null]']) {
    const store = memory();
    store.setItem('c1 request fields', text);
    assert.deepEqual(new RequestColumns(store, {}).names, [], text);
  }
});
