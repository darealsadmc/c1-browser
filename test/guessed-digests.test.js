// On the level without contents an agent may not find out whether a text that it guesses is in a recording.
import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const SECRET = 'https://bank.example/transfer?to=alice';
const digestsIn = (answer) => new Set(JSON.stringify(answer).match(/[0-9a-f]{12}(?=>)/g));

// Answers that say something about a text which the agent itself put in.
const WAYS = {
  'a note': (call, text) => call('note', { target: 'bank', text }),
  'a name': async (call, text, recording) => {
    await call('name', { recording, script: 1, functions: [`1:1=pay: ${text}`], by: 'me' });
    return call('names', {});
  },
  'an error': (call, text) => call('overview', { recording: text }).catch((e) => e.message),
};

for (const [way, ask] of Object.entries(WAYS)) {
  test(`${way} does not tell whether a guess is right`, async (t) => {
    const { store, file } = desk(t);
    const site = new Site('https://bank.example/');
    const at = site.script('https://bank.example/a.js', 'function f(){}');
    site.request(at(1), SECRET, { answer: '{}' });
    const recording = file('bank.c1rec', site.end());
    const { call } = harness(store, { typed: true, structure: true });

    const seen = digestsIn(await call('events', { recording }));
    assert.ok(seen.size > 0);
    const told = digestsIn(await ask(call, SECRET, recording));
    assert.deepEqual([...told].filter((digest) => seen.has(digest)), []); // prettier-ignore
  });
}

test('a name beside a place in code shows its length only', async (t) => {
  const { store, file } = desk(t);
  const site = new Site('https://bank.example/');
  const at = site.script('https://bank.example/a.js', 'function f(){}');
  site.request(at(1), SECRET, { answer: '{}' });
  const recording = file('bank.c1rec', site.end());
  const { call } = harness(store, { typed: true, structure: true });
  await call('name', { recording, script: 1, functions: ['1:1=transferToAliceAtBank'], by: 'me' });
  const names = JSON.stringify(await call('events', { recording })).match(/"known_as":"[^"]*"/g);
  assert.ok(names.length > 0);
  for (const name of names) assert.match(name, /"<\d+ characters>"$/);
});
