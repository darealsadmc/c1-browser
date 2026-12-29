// What a person confirmed is the words with their evidence. An agent must not change either and keep the state.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { stateAfter } from '../src/note-verbs.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { shop } from './shop.js';

async function confirmed(t) {
  const { store, file, save, call } = desk(t, { typed: false });
  const agent = harness(store, { typed: true });
  const session = save(file('a.c1rec', shop()));
  const { id } = await agent.call('note', { target: 'shop.example', text: 'It reads the width' });
  assert.equal((await call('confirm', { id })).state, 'confirmed');
  return { agent, id, session, call, store };
}

test('new words of an agent begin again', async (t) => {
  const { agent, id } = await confirmed(t);
  assert.equal((await agent.call('revise', { id, text: 'It reads the height' })).state, 'suggestion');
});

test('other evidence from an agent begins again', async (t) => {
  const { agent, id, session } = await confirmed(t);
  assert.notEqual((await agent.call('revise', { id, refs: [`instance:${session}`] })).state, 'confirmed');
});

test('the entry says who changed it and when, and what it was', async (t) => {
  const { agent, id, session, call } = await confirmed(t);
  const refs = [`instance:${session}`];
  const changed = await agent.call('revise', { id, refs, by: 'ann' });
  assert.match(
    changed.note,
    /^An agent changed its evidence at \d{4}-[\dT:.-]+Z\. Before, it was confirmed: a person looked at it and agrees\./,
  );
  const [before] = changed.revised;
  assert.deepEqual([before.state, before.data.text, before.data.by], ['confirmed', 'It reads the width', 'ann']);

  // Another change does not bury the first one.
  const again = await agent.call('revise', { id, text: 'It reads the height', by: 'bob' });
  assert.match(again.note, /^An agent changed its evidence .* it was confirmed/);
  assert.deepEqual([again.state, again.revised.length], ['suggestion', 2]);

  const now = await call('confirm', { id });
  assert.deepEqual([now.state, now.note, now.revised.length], ['confirmed', undefined, 2]);
});

test('the same words and evidence once more change nothing', async (t) => {
  const { agent, id } = await confirmed(t);
  const same = await agent.call('revise', { id, text: 'It reads the width', refs: [] });
  assert.deepEqual([same.state, same.revised], ['confirmed', undefined]);
});

test('an agent cannot pass its change off as one of a person', async (t) => {
  const { agent, id } = await confirmed(t);
  const { note } = await agent.call('revise', { id, text: 'It reads nothing', by: 'a person' });
  assert.match(note, /^An agent changed its text/);
});

test('no test overrules what a person decided', () => {
  const [pass, fail] = [{ result: 'pass' }, { result: 'fail' }];
  const decided = '2026-12-29T10:00:00.000Z';
  assert.equal(stateAfter({ state: 'refuted', decided }, [pass]), 'refuted');
  assert.equal(stateAfter({ state: 'confirmed', decided }, [fail]), 'confirmed');
  assert.equal(stateAfter({ state: 'confirmed' }, [fail]), 'confirmed', 'from a store without that column');
  assert.equal(stateAfter({ state: 'suggestion' }, [pass]), 'supported');
  assert.equal(stateAfter({ state: 'refuted', tests: '[]' }, [fail, pass]), 'refuted');
});

test('a name with evidence from the open browser says when that was', async (t) => {
  const { store, dir, file, save } = desk(t, { typed: false });
  save(file('a.c1rec', shop()));
  new OpenBrowser(path.join(dir, 'data/profile')).write(shop());
  const { call } = harness(store, { typed: true });
  const { scripts } = await call('scripts', { recording: 'live' });
  const { event } = (await call('events', { recording: 'live', limit: 1 })).events[0];
  const functions = ['1:1=look'];
  await call('name', { recording: 'live', script: scripts[0].script, functions, refs: [`live:${event}`], by: 'ann' });
  const [name] = (await call('names')).items;
  assert.match(name.data.refs[0], /^live:\d+ at \d{4}-[\dT:.-]+Z$/);
});
