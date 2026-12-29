// What a person confirmed is the words with their evidence. An agent must not change either and keep the state.
import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { shop } from './shop.js';

async function confirmed(t) {
  const { store, file, save, call } = desk(t, { typed: false });
  const agent = harness(store, { typed: true });
  const session = save(file('a.c1rec', shop()));
  const { id } = await agent.call('note', { target: 'shop.example', text: 'It reads the width' });
  assert.equal((await call('confirm', { id })).state, 'confirmed');
  return { agent, id, session };
}

test('new words of an agent begin again', async (t) => {
  const { agent, id } = await confirmed(t);
  assert.equal((await agent.call('revise', { id, text: 'It reads the height' })).state, 'suggestion');
});

test('other evidence from an agent begins again', { todo: 'Checked claims' }, async (t) => {
  const { agent, id, session } = await confirmed(t);
  assert.notEqual((await agent.call('revise', { id, refs: [`instance:${session}`] })).state, 'confirmed');
});
