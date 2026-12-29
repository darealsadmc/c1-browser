// Ways past the list of hidden sites: the file with it cannot be read, a frame of a shown site inside of a hidden page,
// and what a mark or a note keeps of the time when the site was shown.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ANSWER } from '../src/answers.js';
import { makeTapes } from '../src/tape.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { Site } from './shop.js';

const [HIDDEN, WORD] = ['vault.example', 'secretInTheVault'];
const RIGHTS = 'C1 agents.json';
const rightsIn = (dir) => path.join(dir, 'data/profile', RIGHTS);
function hide(dir, text = JSON.stringify({ level: 'read', sites: [], hidden: [HIDDEN] })) {
  fs.mkdirSync(path.dirname(rightsIn(dir)), { recursive: true });
  fs.writeFileSync(rightsIn(dir), text);
}
function visit() {
  const site = new Site(`https://${HIDDEN}/`);
  const at = site.script(`https://${HIDDEN}/a.js`, 'function a(){return 1}');
  site.read(at(1), 'Navigator', 'get language', WORD);
  return site.end();
}
async function begin(t) {
  const all = desk(t, { typed: true, mask: false });
  const recording = all.file('visit.c1rec', visit());
  const says = async () => JSON.stringify(await all.call('events', { recording }).catch((e) => e.message)).includes(WORD);
  assert.ok(await says(), 'it is told while nothing is hidden');
  hide(all.dir);
  assert.ok(!(await says()), 'and not when the site is hidden');
  return { ...all, says };
} // prettier-ignore

// Windows says this for a moment while the browser puts a new file in the place of the old one.
for (const code of ['EBUSY', 'ENOENT'])
  test(`the site stays hidden while the list gives ${code}`, async (t) => {
    const { says } = await begin(t);
    const { readFileSync } = fs;
    t.mock.method(fs, 'readFileSync', (file, ...how) => {
      if (String(file).endsWith(RIGHTS)) throw Object.assign(new Error(code), { code });
      return readFileSync(file, ...how);
    });
    assert.ok(!(await says()));
  });

test('a damaged list allows nothing', async (t) => {
  const { dir, says } = await begin(t);
  hide(dir, '{"level":"off","hidden":["vault.exa');
  assert.ok(!(await says()));
});

test('calls leaves out a shown frame in a hidden page', async (t) => {
  const { call, dir, store } = desk(t, { typed: true, mask: false });
  const api = 'Document.referrer';
  const text = Buffer.from(`https://${HIDDEN}/account?n=${WORD}`);
  const said = { api, first: 0, count: 1, kind: ANSWER.latin1, text };
  const frame = { url: 'https://shop.example/widget', path: '0/1', worker: false, apis: new Map([[api, [said]]]) };
  const page = { url: `https://${HIDDEN}/account`, path: '0', worker: false, apis: new Map([['Navigator.language', [said]]]) };
  const config = JSON.stringify({ tape: store.put(makeTapes([page, frame])), exact: true });
  const id = store.insert('instances', { label: 'x', url: 'https://shop.example/', started: '', config });
  hide(dir);
  const answer = await call('calls', { id, api }).catch((e) => e.message);
  assert.ok(!JSON.stringify(answer).includes(WORD));
}); // prettier-ignore

// The same library on a shown and on the hidden site, marked where it is hidden.
test('a mark on a script does not say its address on the hidden site', async (t) => {
  const { call, file, save, dir, store } = desk(t, { typed: true, mask: false });
  const at = (home) => {
    const site = new Site(home);
    site.script(`${home}lib.js`, 'function lib(){return 1}');
    return save([file(`${new URL(home).host}.c1rec`, site.end())]);
  };
  const [theirs, ours] = [at(`https://${HIDDEN}/`), at('https://shop.example/')];
  const person = harness(store, { mask: false }).call;
  const [{ id: script }] = (await person('show', { id: theirs })).scripts;
  await person('mark', { recording: String(theirs), script, text: 'look' });
  hide(dir);
  for (const input of [{}, { recording: String(ours) }])
    assert.ok(!JSON.stringify(await call('marks', input)).includes(HIDDEN), JSON.stringify(input));
}); // prettier-ignore

test('a diff in the notebook does not keep values of the hidden site', async (t) => {
  const { call, dir, store } = desk(t, { typed: true, mask: false });
  const places = JSON.stringify(['shop.example', HIDDEN]);
  const capture = (n) => {
    const made = { label: 'made', url: 'https://shop.example/', started: '', ended: '2027', config: '{}', places };
    const instance = store.insert('instances', made);
    const sent = { method: 'POST', type: 'Fetch', status: 200, req_headers: '{}', resp_headers: '{}' };
    const url = `https://${HIDDEN}/api?n=${WORD}${n}`;
    store.insert('requests', { instance, place: JSON.stringify([HIDDEN]), url, ...sent });
    return instance;
  };
  const [a, b] = [capture(1), capture(2)];
  await call('diff', { a: `${a},${b}`, save: 'project' });
  hide(dir);
  await assert.rejects(call('diff', { a: `${a},${b}` }), /hidden from agents/);
  assert.ok(!JSON.stringify(await call('notebook', { target: 'project' })).includes(WORD));
}); // prettier-ignore

test('seen_before answers after another verb while a site is hidden', async (t) => {
  const { call, file, save, dir } = desk(t, { typed: true, mask: false });
  const site = new Site('https://shop.example/');
  site.script('https://shop.example/a.js', 'function a(){return 1}');
  const recording = String(save([file('visit.c1rec', site.end())]));
  hide(dir);
  await call('marks', {}); // Any answer from the store, so that its tables are covered
  assert.ok((await call('seen_before', { recording })).items);
});

// `names` leaves such a name out, but the same function in a script of a shown site takes it over.
test('a name given on the hidden site is not carried over', async (t) => {
  const { call, file, save, dir, store } = desk(t, { typed: true, mask: false });
  const same = 'function pack(list) { let out = ""; for (const one of list) out += String.fromCharCode(one ^ 77); return out; }';
  const at = (home, more) => {
    const site = new Site(home);
    site.read(site.script(`${home}a.js`, `${same}${more}`)(1), 'Navigator', 'get language', 'de');
    return save([file(`${new URL(home).host}.c1rec`, site.end())]);
  };
  const [theirs, ours] = [at(`https://${HIDDEN}/`, '\nvar a;'), at('https://shop.example/', '\nvar b;')];
  const person = harness(store, { mask: false }).call;
  const [{ id: script }] = (await person('show', { id: theirs })).scripts;
  await person('name', { recording: String(theirs), script, functions: [`1:1=${WORD}: ${WORD}`] });
  hide(dir);
  assert.equal((await call('names', {})).total, 0);
  const told = [await call('names', { recording: String(ours) }), await call('events', { id: ours })];
  assert.deepEqual(told.map((answer) => JSON.stringify(answer).includes(WORD)), [false, false]);
}); // prettier-ignore

test('an answer that is under way is held to the list as it is at the end', async (t) => {
  const { call, dir } = desk(t, { typed: true, mask: true });
  new OpenBrowser(path.join(dir, 'data/profile')).write(visit());
  const asked = call('events', { recording: 'live' }).catch((e) => e.message);
  await new Promise((go) => {
    setTimeout(go, 50); // The answer waits 300 ms for what the page stored last, see src/settled.js
  });
  hide(dir);
  assert.ok(!JSON.stringify(await asked).includes(WORD));
}); // prettier-ignore

// Code that asked nothing and sent nothing leaves a script and no event.
const FRAMES = {
  'of the hidden site': { url: `https://${HIDDEN}/`, origin: `https://${HIDDEN}`, path: '0/1' },
  'of which nobody knows whose it is': { url: 'about:blank', origin: 'null', path: '0/7/1' },
};
for (const [name, place] of Object.entries(FRAMES))
  test(`a recording with a frame ${name} that only ran code`, async (t) => {
    const { call, file, dir } = desk(t, { typed: true, mask: false });
    const site = new Site('https://shop.example/');
    site.read(site.script('https://shop.example/a.js', 'function a(){}')(1), 'Navigator', 'get language', 'de');
    const add = (kind, fields) => site.add(kind, fields, { process: 4243, stream: 1, realm: 1 });
    add('StreamBegin', { type: 'page' });
    add('RealmBegin', { frame: 'FRAME9', top: 'FRAME1', ...place });
    add('ScriptCompiled', { script: 5, type: 0, url: '', source: `/* ${WORD} */`, line: 0, column: 0 });
    const recording = file('visit.c1rec', site.end());
    hide(dir);
    const { scripts, total, left_out: left } = await call('scripts', { recording });
    assert.deepEqual([scripts.map((s) => s.script), total, left], [[1], 1, 1], 'only that there is one');
    const said = JSON.stringify(await call('deobfuscate', { script: `${recording}:2` }).catch((e) => e.message));
    assert.ok(!said.includes(WORD), 'deobfuscate');
    await assert.rejects(call('bundle', { recording }), /hidden from agents/);
    await assert.rejects(call('import', { recording }), /hidden from agents/);
  }); // prettier-ignore
