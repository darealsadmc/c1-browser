// Requests to one address within a millisecond stay apart in a saved session: every answer is about the one asked for.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const SENT = ['alpha', 'bravo bravo', 'charlie charlie charlie'];

// Each request is sent by a function of its own, and its answer is what it sent in capitals.
async function visit(t, apart) {
  const { call, file, save } = desk(t, { mask: false });
  const site = new Site();
  const at = site.script('https://a.example/a.js', 'function first(){}\nfunction second(){}\nfunction third(){}');
  SENT.forEach((body, n) => {
    site.request(at(n + 1), 'https://a.example/in', { method: 'POST', body, answer: body.toUpperCase() });
    site.wait(apart - 7); // A request is seven records, each a millisecond after the last
  });
  site.wait(30);
  const id = save([file('a.c1rec', site.end())]);
  const { events } = await call('events', { id, kind: 'send' });
  assert.equal(events.length, SENT.length);
  return (verb) => Promise.all(events.map(({ event }) => call(verb, { id, event })));
}

const functionOf = (answer) => answer.stack[0].split(' ')[0];

test('requests a few milliseconds apart are told apart', async (t) => {
  const ask = await visit(t, 5);
  assert.deepEqual((await ask('body')).map((a) => a.data), SENT.map((s) => s.toUpperCase())); // prettier-ignore
  assert.deepEqual((await ask('why')).map(functionOf), ['first', 'second', 'third']);
});

test('body gives the answer of the request that was asked for', async (t) => {
  const ask = await visit(t, 0.2);
  assert.deepEqual((await ask('body')).map((a) => a.data), SENT.map((s) => s.toUpperCase())); // prettier-ignore
});

test('why names the function that sent this request', async (t) => {
  const ask = await visit(t, 0.2);
  assert.deepEqual((await ask('why')).map(functionOf), ['first', 'second', 'third']);
});

test('follow follows this request', async (t) => {
  const ask = await visit(t, 0.2);
  const sizes = (await ask('follow')).map((a) => Number(/sent (\d+) bytes/.exec(a.followed.what)[1]));
  assert.deepEqual(sizes, SENT.map((s) => s.length)); // prettier-ignore
});
