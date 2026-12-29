// One search over a whole recording, as the Search view of the C1 page shows it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { search, turns } from '../src/search.js';
import { Session } from '../src/session.js';
import { AGENT, shop } from './shop.js';

const read = (bytes) => {
  const session = new Session();
  session.feed(new Uint8Array(bytes));
  session.end();
  return session;
};
const told = ({ rows }) => rows.map((r) => [r.group, r.where, r.field, r.way, r.isFirst && 'first'].filter(Boolean).join(' ')); // prettier-ignore

test('a value is followed from the API that gave it to where it was sent', async () => {
  const found = await search(read(shop()), { text: AGENT });
  assert.deepEqual(told(found), [
    'readings value read first',
    'readings value packed', // The text that JSON.stringify made
    'requests sent body d (base64).ua used',
  ]);
  assert.deepEqual([found.total.readings, found.total.requests, found.total.code], [2, 1, 0]);
});

test('what a server sent came from there, before the page could use it', async () => {
  const [first] = (await search(read(shop()), { text: 'q8c1-77aa-visitor' })).rows;
  assert.deepEqual([first.group, first.where, first.way, first.isFirst], ['requests', 'answer', 'server', true]);
});

test('every place in code is a row with its line, and patterns and bytes are found', async () => {
  const session = read(shop());
  const code = (await search(session, { text: 'return' })).rows.filter((r) => r.group === 'code');
  const places = code.map((r) => `${r.who.line}:${r.who.column}`);
  assert.deepEqual(places, ['1:18', '2:18', '3:21', '5:19']);
  const { source } = session.scripts[code[0].who.script];
  assert.equal(source.slice(code[1].offset, code[1].offset + code[1].length), 'return');
  const calls = await search(session, { text: '/JSON\\.\\w+\\(/' });
  assert.deepEqual(calls.rows.map((r) => [r.group, r.who.line]), [['code', 3]]); // prettier-ignore
  const bytes = await search(session, { text: 'hex:6e 61 76 69 67' }); // "navig"
  assert.equal(bytes.rows.filter((r) => r.group === 'code').length, 2);
  assert.match(bytes.rows[0].near, /6e 61 76 69 67/);
  assert.equal((await search(session, { text: '/x*/' })).total.code, 0, 'nothing at all is no place');
  await assert.rejects(search(session, { text: '/(/' }), /Not a pattern/);
  await assert.rejects(search(session, { text: 'hex:0g' }), /pairs of hex digits/);
});

test('a long search lets others have their turn and ends when nobody wants it', async () => {
  let isWanted = true;
  const parts = [];
  const pause = turns(
    (done) => parts.push(done),
    () => isWanted,
  );
  const busy = () => {
    const end = performance.now() + 15;
    while (performance.now() < end);
  };
  busy();
  await pause(0.25);
  await pause(0.3); // No time has gone by
  assert.deepEqual(parts, [0.25]);
  isWanted = false;
  busy();
  await assert.rejects(pause(0.5), /Something else/);
});
