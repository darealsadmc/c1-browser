// A mark, a name or a note that points to something of a hidden site is left out of every list, and counted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { HIDDEN, visit } from './hidden-visit.js';

const allow = (dir, hidden) => {
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden }));
};

async function begin(t) {
  const all = desk(t, { typed: true, mask: false });
  const id = all.save([all.file('visit.c1rec', visit())]);
  const person = harness(all.store, { mask: false }).call;
  const { events } = await person('events', { id, limit: 500 });
  const { scripts, requests } = await person('show', { id });
  const eventOf = (word) => events.find((e) => JSON.stringify(e).includes(word)).event;
  const theirs = {
    event: eventOf('readInTheVault'),
    script: scripts.find((s) => s.url.includes('vault-app')).id,
    request: requests.find((r) => r.url.includes('sentFromTheVault')).id,
  };
  const ours = {
    event: eventOf('en-GB'),
    script: scripts.find((s) => s.url.includes('shop.example')).id,
    request: requests.find((r) => r.url.includes('/login')).id,
  };
  return { ...all, id: String(id), person, theirs, ours };
}
const texts = (rows) => rows.map((row) => row.text ?? row.data?.text).filter(Boolean).toSorted(); // prettier-ignore

test('marks on hidden events and scripts are left out and counted', async (t) => {
  const { call, person, dir, id, theirs, ours } = await begin(t);
  for (const [word, { event, script }] of Object.entries({ theirs, ours })) {
    await person('mark', { recording: id, event, text: `event ${word}` });
    await person('mark', { recording: id, script, text: `script ${word}` });
  }
  assert.equal((await call('marks', {})).left_out, undefined);
  allow(dir, [HIDDEN]);
  const { items, total, left_out: left } = await call('marks', {});
  assert.deepEqual([texts(items), total, left], [['event ours', 'script ours'], 2, 2]);
  assert.equal((await person('marks', {})).total, 4);
});

test('a mark that does not say whose it is gets that from the saved event', async (t) => {
  const { call, person, dir, id, theirs, ours, store } = await begin(t);
  for (const { event } of [theirs, ours]) await person('mark', { recording: id, event, text: `mark ${event}` });
  store.db.exec('UPDATE marks SET place=NULL'); // As the C1 page and earlier versions leave them
  allow(dir, [HIDDEN]);
  const { items, left_out: left } = await call('marks', {});
  assert.deepEqual([texts(items), left], [[`mark ${ours.event}`], 1]);
  store.db.exec('DELETE FROM main.events; UPDATE marks SET place=NULL');
  const none = await call('marks', {});
  assert.deepEqual([none.total, none.left_out, none.in_no_session], [0, undefined, 2], 'no event is left to say it');
  assert.match(none.in_no_session_are, /no saved session has/);
});

test('notes that refer to something hidden, or are about it, are left out and counted', async (t) => {
  const { call, person, dir, id, theirs, ours } = await begin(t);
  const note = async (target, text, refs) => (await person('note', { target, text, refs })).id;
  const kept = [
    await note('shop', 'free text that names vault.example', []),
    await note('shop', 'ours', Object.entries(ours).map(([kind, n]) => `${kind}:${n}`)),
  ]; // prettier-ignore
  const gone = [await note(`www.${HIDDEN}`, 'about it', []), await note('shop', 'the visit', [`instance:${id}`])];
  for (const [kind, n] of Object.entries(theirs)) gone.push(await note('shop', kind, [`${kind}:${n}`]));
  const revised = await note('shop', 'was theirs', [`event:${theirs.event}`]);
  gone.push(revised);
  await person('revise', { id: revised, text: 'is ours', refs: [`event:${ours.event}`] });
  allow(dir, [HIDDEN]);

  const rows = await call('notebook', { target: 'shop' });
  assert.deepEqual(rows.filter((n) => n.id).map((n) => n.id), kept); // prettier-ignore
  assert.equal(rows.at(-1).left_out, 5);
  const books = await call('notebook', {});
  assert.deepEqual([books[0].target.text, books[0].notes, books.length, books.at(-1).left_out], ['shop', 2, 2, 6]);
  for (const n of gone) await assert.rejects(call('revise', { id: n, text: 'x' }), /hidden from agents/);
  const refs = [`event:${theirs.event}`];
  await assert.rejects(call('note', { target: 'shop', text: 'x', refs }), /hidden from agents/);
  assert.equal((await person('notebook', { target: 'shop' })).length, 7);
});

test('names in a hidden script are left out and counted', async (t) => {
  const { call, person, dir, id, theirs, ours, store } = await begin(t);
  for (const { script } of [theirs, ours]) {
    await person('name', { recording: id, script, functions: ['1:1=thing: does it'] });
  }
  allow(dir, [HIDDEN]);
  const { total, left_out: left } = await call('names', {});
  assert.deepEqual([total, left], [1, 1]);

  const { items } = await call('names', { recording: String(id) });
  assert.equal(items.length, 1, 'the same function in the other script does not take the hidden name over');

  // Names from the C1 page do not say where they were given.
  store.db.exec('UPDATE names SET place=NULL');
  const again = harness(store, { typed: true, mask: false }).call;
  assert.deepEqual([(await again('names', {})).total, (await again('names', {})).left_out], [1, 1]);
  store.db.prepare('DELETE FROM main.scripts WHERE instance=?').run(id);
  const none = await again('names', {});
  assert.deepEqual([none.total, none.left_out, none.in_no_session], [0, undefined, 2]);
  allow(dir, []);
  assert.deepEqual([(await again('names', {})).total, (await again('names', {})).in_no_session], [2, undefined]);
});
