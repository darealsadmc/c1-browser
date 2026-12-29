// The Search view says where it stopped before the end.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { search } from '../src/search.js';
import { pageModule } from './page-files.js';

const { limitsOf } = await pageModule('search-view.js');
const inScript = async (places) => {
  const session = new Session();
  session.scripts = [{ id: 1, at: 0, url: 'https://a.example/a.js', source: 'x;'.repeat(places) }];
  return limitsOf(await search(session, { text: 'x' }));
};

test('a search that listed everything says nothing', async () => {
  assert.equal(await inScript(200), '');
});
test('places that are not listed or not counted are said', async () => {
  assert.equal(await inScript(201), '1 script with only the first 200 places listed');
  assert.match(await inScript(5000), /first 200 places listed {2}at most 1,000 counted in one text$/);
});
test('rows that are left out are said', () => {
  const rows = [{ group: 'readings' }];
  assert.equal(limitsOf({ rows, total: { readings: 30_000 } }), 'the first 1 of 30K rows');
});
