// What a recording leaves out for a hidden site is left out of the saved session as well, also when no row of the store
// names the address of that site.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const [VALUE, CODE] = ['readInTheVault', 'codeInTheVault'];
const IN_FRAME = { process: 4243, stream: 1, realm: 1 };

// A page of a shown site, and a place in it where code made by eval reads something.
function visit(place, type = 'page') {
  const site = new Site('https://shop.example/');
  const add = (kind, fields) => site.add(kind, fields, IN_FRAME);
  add('StreamBegin', { type });
  add('RealmBegin', { frame: 'FRAME9', top: 'FRAME1', ...place });
  add('ScriptCompiled', { script: 5, type: 0, url: '', source: `/* ${CODE} */`, line: 0, column: 0 });
  const read = { api: 'Navigator', name: 'get userAgent', value: VALUE, valueKind: 'string', count: 1, total: 1 };
  add('ApiCall', { ...read, stack: [{ script: 5, line: 1, column: 1 }] });
  return site.end();
}

function hide(dir) {
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  const rights = { level: 'read', sites: [], hidden: ['vault.example'], redact: true };
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(rights));
}

async function leaksOf(t, bytes) {
  const { call, file, save, store, dir } = desk(t, { typed: true, mask: true });
  hide(dir);
  const recording = file('visit.c1rec', bytes);
  const id = save([recording]);
  const events = store.all('SELECT id FROM events').map(({ id: event }) => ({ event }));
  const asked = [
    ['events', { recording }],
    ['events', { id }],
    ...['why', 'value', 'source'].flatMap((verb) => events.map((input) => [verb, input])),
    ...store.all('SELECT hash FROM scripts').map((input) => ['body', input]),
    ['search', { text: CODE }],
  ];
  const leaks = [];
  for (const [verb, input] of asked) {
    const { text, ...said } = await call(verb, input).catch((e) => ({ error: e.message }));
    if ([VALUE, CODE].some((word) => JSON.stringify([text, said]).includes(word))) leaks.push(`${verb} ${Object.keys(input)}`);
  } // prettier-ignore
  return leaks;
}

test('a frame of the hidden site, named by its address', async (t) => {
  const origin = 'https://vault.example';
  assert.deepEqual(await leaksOf(t, visit({ url: `${origin}/`, origin, path: '0/1' })), []);
});

const PLACES = {
  'about:srcdoc that says its origin': [{ url: 'about:srcdoc', origin: 'https://vault.example', path: '0/1' }],
  'a frame of which nothing says whose it is': [{ url: 'about:blank', origin: 'null', path: '0/7/1' }],
  'a worker from a blob without an origin': [{ url: 'blob:null/1-2' }, 'worker'],
};
for (const [name, place] of Object.entries(PLACES)) {
  test(name, async (t) => assert.deepEqual(await leaksOf(t, visit(...place)), []));
}

test('what a person wrote about the hidden site is in no list', async (t) => {
  const { call, file, save, store, dir } = desk(t, { typed: true, mask: true });
  const origin = 'https://vault.example';
  const id = save([file('visit.c1rec', visit({ url: `${origin}/`, origin, path: '0/1' }))]);
  const person = harness(store, { mask: false }).call;
  const { events } = await person('events', { id });
  const { event } = events.find((e) => JSON.stringify(e).includes(VALUE));
  await person('mark', { recording: String(id), event, text: `mark ${VALUE}` });
  await person('note', { target: 'vault.example', text: `note ${VALUE}`, refs: [`event:${event}`] });
  hide(dir);
  const lists = [
    await call('marks', {}),
    await call('notebook', {}),
    await call('notebook', { target: 'vault.example' }),
  ];
  assert.deepEqual(lists.map((list) => new RegExp(`${VALUE}|vault`).test(JSON.stringify(list))), [false, false, false]); // prettier-ignore
});
