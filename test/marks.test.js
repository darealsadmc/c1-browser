// Marks that people and agents leave on requests, calls and scripts, and that stay when a recording is saved.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { markedAs } from '../src/name-lines.js';
import { opener } from '../src/opened.js';
import { desk } from './desk.js';
import { CANARY, outside } from './hostile.js';
import { shop } from './shop.js';

const twice = (site, at) => [site.request(at(4), 'https://collect.example/x'), site.request(at(4), 'https://collect.example/x')]; // prettier-ignore

test('a mark stands beside its row in a file and in the session that was saved from it', async (t) => {
  const x = desk(t, { typed: true });
  const recording = x.file('visit.c1rec', shop({ extra: twice }));
  const numberOf = async (kind) => (await x.call('events', { recording, kind, limit: 500 })).events.at(-1).event;
  const [read, sent] = [await numberOf('take'), await numberOf('send')];
  const { scripts } = await x.call('scripts', { recording });
  const [{ script }] = scripts;
  const all = [{ event: read, color: 'red' }, { event: sent, text: 'the payload' }, { script, color: 'blue', text: 'the VM' }]; // prettier-ignore
  for (const one of all) await x.call('mark', { recording, by: 'bob', ...one });
  const marked = async (name) => {
    const rows = [...(await x.call('events', { recording: name, limit: 500 })).events, ...(await x.call('scripts', { recording: name })).scripts]; // prettier-ignore
    return rows.filter((r) => r.marks).map((r) => r.marks.map((m) => [m.color, m.data.text]));
  };
  const expected = [[['red', undefined]], [[undefined, 'the payload']], [['blue', 'the VM']]];
  assert.deepEqual((await marked(recording)).sort(), expected.sort());
  x.save([recording]);
  assert.deepEqual((await marked('1')).sort(), expected.sort());
  assert.equal((await x.call('marks', { recording: '1' })).total, 3);
  assert.equal((await x.call('marks')).total, 3);
  // Without colour and text it is gone.
  await x.call('mark', {
    recording: '1',
    by: 'bob',
    event: (await x.call('marks', { recording: '1' })).items[0].event,
  });
  assert.equal((await x.call('marks', { recording })).total, 2);
  assert.equal((await x.call('marks', { recording: x.file('other.c1rec', shop({ start: 1 })) })).total <= 2, true);
});

test('the person and an agent see each other, and neither replaces the other', async (t) => {
  const x = desk(t, { typed: true });
  const recording = x.file('visit.c1rec', shop());
  const profile = path.join(x.store.dir, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  const opened = opener(x.store)(recording);
  const item = opened.session.items.find((i) => i.kind === 'send');
  const event = opened.eventOf(item);
  const line = { id: 'a1', do: 'mark', on: markedAs(item), color: 'green', text: 'mine', about: `GET ${CANARY}`, by: 'Ada', person: true, created: '2026-01-02T03:04:05.000Z' }; // prettier-ignore
  fs.writeFileSync(path.join(profile, 'C1 names.jsonl'), `${JSON.stringify(line)}\n`);
  await x.call('mark', { recording, event, color: 'red', text: `it says ${CANARY}`, by: 'bob' });
  const { items } = await x.call('marks', { recording });
  assert.deepEqual(items.map((m) => [m.color, m.data.by]), [['green', 'Ada (a person)'], ['red', 'bob']]); // prettier-ignore
  assert.deepEqual(outside(items).filter((s) => s.includes(CANARY)), []); // prettier-ignore
  const why = await x.call('why', { recording, event });
  assert.deepEqual(why.marks.map((m) => m.color), ['green', 'red']); // prettier-ignore
  assert.deepEqual(outside(why).filter((s) => s.includes(CANARY)), []); // prettier-ignore
  const copy = JSON.parse(fs.readFileSync(path.join(profile, 'C1 names.json'), 'utf8'));
  assert.deepEqual(copy.marks.map((m) => m.color), ['green', 'red']); // prettier-ignore
  await assert.rejects(x.call('mark', { recording, event, color: 'red' }), /Missing by/);
  await assert.rejects(x.call('mark', { recording, color: 'red', by: 'bob' }), /either event or script/);
});
