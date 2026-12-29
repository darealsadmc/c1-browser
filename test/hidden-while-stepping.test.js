// A person hides a site while a replay of it stands open: the agent must not go on looking around in it. The browser is
// a stand-in that stops where it is told to, see stepper.test.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ANSWER } from '../src/answers.js';
import { HeldBack } from '../src/held-back.js';
import { stepVerbs } from '../src/step-verbs.js';
import { Store } from '../src/store.js';
import { makeTapes } from '../src/tape.js';
import { Recording } from './write-recording.js';

const URL = 'https://vault.example/';
const API = ['Navigator', 'language'];
const page = { process: 7 };

async function standIn(_store, _id, { stop: [rule] }) {
  const recording = new Recording();
  recording.add('StreamBegin', { type: 'page' }, page);
  recording.add('RealmBegin', { url: URL, frame: 'F', top: 'F' }, page);
  let [sent, task, leave] = [0, 0];
  const halt = (call) => {
    const locals = Buffer.from(JSON.stringify([{ fn: 'f', vars: [['local', 'key', '{...}', true]] }]));
    const stack = [{ script: 1, line: 2, column: 5 }];
    recording.add('Pause', { type: 1, task: ++task, api: API[0], name: API[1], count: 1, offset: call, locals, stack }, page);
  };
  halt(rule.call);
  return {
    closed: new Promise((go) => {
      leave = go;
    }),
    read() {
      const part = recording.bytes.subarray(sent);
      sent += part.length;
      return part;
    },
    async order(name, what) {
      const said = JSON.stringify({ kind: 'object', text: 'secretInTheVault', properties: [] });
      if (name === 'look') recording.add('Looked', { task: JSON.parse(what).id, value: said }, page);
      else recording.add('Pause', { type: 2, task }, page);
      if (name === 'next') halt(rule.call + 1);
    },
    close: async () => leave(),
  };
} // prettier-ignore

for (const [verb, input] of Object.entries({ open_variable: { path: ['key'] }, step: { how: 'next' } }))
  test(`${verb} is refused once the site is hidden`, async (t) => {
    const store = Store.temporary();
    const text = (first) => ({ api: API.join('.'), first, count: 1, kind: ANSWER.latin1, text: Buffer.from('secretInTheVault') });
    const tape = { url: URL, worker: false, apis: new Map([[API.join('.'), [text(0), text(1)]]]) };
    const config = JSON.stringify({ tape: store.put(makeTapes([tape])), exact: true });
    const id = store.insert('instances', { label: 'x', url: URL, started: '', places: '["vault.example"]', config });
    let hidden = [];
    const held = new HeldBack(store, () => hidden);
    const given = Object.fromEntries(['str', 'int', 'flag'].map((name) => [name, (description) => ({ description })]));
    const sessionOf = (instance) => held.session(instance);
    const { verbs, end } = stepVerbs(store, { ...given, alone: (job) => job(), held, sessionOf, run: standIn });
    t.after(async () => {
      await end();
      store.remove();
    });
    const go = () => verbs.go_to_call.run({ id, api: API.join('.'), page: 1, call: 1 });
    await go();
    hidden = ['vault.example'];
    await assert.rejects(verbs[verb].run(input));
    await assert.rejects(go(), /hidden from agents/);
  }); // prettier-ignore
