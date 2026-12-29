// Two data folders can use one profile, and names go from one to the other through a file for the C1 page. What a name was
// made from has to go with it. The second test is about the list of hidden sites itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const HIDDEN = 'vault.example';
const WORD = 'secretInTheVault';
const CODE = 'function pack(list) { return list.map((one) => one ^ 77).join("") + "a function that is long enough"; }';

function visit(home) {
  const site = new Site(home);
  site.read(site.script(`${home}a.js`, CODE)(1), 'Navigator', 'get language', 'de');
  return site.end();
}
function hide(dir, hidden) {
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden }));
}

test('a name keeps its places on the way to another store', async (t) => {
  const { dir, store, file, save } = desk(t);
  const recording = file('vault.c1rec', visit(`https://${HIDDEN}/`));
  save([recording]);
  const shown = file('shop.c1rec', visit('https://shop.example/'));
  const before = process.env.C1_PROFILE;
  process.env.C1_PROFILE = path.join(dir, 'data/profile');
  const second = Store.temporary(); // The folder of the first one is removed before this one is closed
  t.after(() => {
    if (before === undefined) delete process.env.C1_PROFILE;
    else process.env.C1_PROFILE = before;
    second.remove();
  });
  hide(dir, []);
  await harness(store).call('name', { recording, script: 1, functions: [`1:1=${WORD}: ${WORD}`] });
  await harness(second).call('import', { recording: shown });
  const { call } = harness(second, { typed: true, mask: false });
  assert.equal((await call('names', {})).total, 1, 'it came through the profile');
  hide(dir, [HIDDEN]);
  assert.ok(!JSON.stringify(await call('names', {})).includes(WORD), 'names');
  assert.ok(!JSON.stringify(await call('events', { recording: shown })).includes(WORD), 'events');
}); // prettier-ignore

test('a site that is hidden twice', async (t) => {
  const { call, dir, file } = desk(t, { typed: true, mask: false });
  const recording = file('shop.c1rec', visit('https://shop.example/'));
  hide(dir, [HIDDEN, HIDDEN]);
  assert.equal((await call('events', { recording })).total, 1);
}); // prettier-ignore
