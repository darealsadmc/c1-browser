// A list is read page by page. Its total is that of the whole list, on every page.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const SCRIPTS = 6;

function recording(file) {
  const site = new Site();
  for (let n = 1; n <= SCRIPTS; n++) {
    const line = site.script(`https://cdn.example/${n}.js`, 'function look(){}');
    site.read(line(1), 'Screen', `get part${n}`, n);
  }
  return file('a.c1rec', site.end());
}

for (const [verb, given] of [
  ['slice', { view: 'apis' }],
  ['events', {}],
  ['events', { kind: 'take' }],
  ['scripts', {}],
  ['scripts', { kind: 'url' }],
])
  test(`${verb} ${JSON.stringify(given)} gives the same total on every page, and each row once`, async (t) => {
    const { call, file } = desk(t);
    const asked = { recording: recording(file), ...given, limit: 2 };
    const pages = [];
    for (let after = 0; after !== undefined;) {
      const page = await call(verb, { ...asked, after });
      pages.push(page);
      after = page.more && Number(/after: (\d+)/.exec(page.more)[1]);
    }
    const rows = pages.map((p) => p.events ?? p.scripts ?? p.rows);
    assert.deepEqual(
      rows.map((r) => r.length),
      [2, 2, 2],
    );
    assert.equal(new Set(rows.flat().map((r) => JSON.stringify(r))).size, SCRIPTS);
    assert.deepEqual(
      pages.map((p) => p.total),
      [SCRIPTS, SCRIPTS, SCRIPTS],
    );
  });

test('a saved session has one total too', async (t) => {
  const { call, file, save } = desk(t);
  const id = save([recording(file)]);
  for (const verb of ['events', 'scripts']) {
    const first = await call(verb, { id, limit: 2 });
    const after = Number(/after: (\d+)/.exec(first.more)[1]);
    const next = await call(verb, { id, limit: 2, after });
    assert.deepEqual([first.total, next.total], [SCRIPTS, SCRIPTS]);
  }
});
