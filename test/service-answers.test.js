// The service answers events and overview as src/verbs.js does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { importRecording } from '../src/import.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { allow, askHere, askService, compareAll, compared, serviceOf } from './answer-pairs.js';
import { skip } from './built-service.js';
import { pages } from './made-up-pages.js';
import { OpenBrowser } from './open-browser.js';
import { Site, shop } from './shop.js';
import { inParts } from './write-recording.js';

const DATA = path.join(import.meta.dirname, 'data');
const WITHOUT = [[], ['vault.example'], ['shop.example', 'mail.example.co.uk']];

function saveAs(store, name, bytes) {
  const file = path.join(store.dir, `${name}.c1rec`);
  fs.writeFileSync(file, bytes);
  return file;
}
test('a recording that is a file gets the same answers', { skip }, async (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const names = fs.readdirSync(DATA).filter((name) => name.endsWith('.c1rec'));
  const files = [...names.map((name) => path.join(DATA, name)), saveAs(store, 'shop', shop({ words: 'é🦀' }))];
  for (const hidden of WITHOUT) await compareAll(store, files, { hidden });
  const made = [1, 2, 3, 4].map((seed) => saveAs(store, `made-${seed}`, pages(seed)));
  let sum = 0;
  for (const [seed, hidden] of WITHOUT.entries()) sum += (await compareAll(store, made, { hidden }, { seed })).events;
  assert.ok(sum > 3000, String(sum));
});
test('a saved session gets the same answers', { skip }, async (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  // A session without private windows is answered from its rows, any other from its recording.
  const names = fs.readdirSync(DATA).filter((name) => name.endsWith('.c1rec'));
  const files = [
    ...names.map((name) => path.join(DATA, name)),
    saveAs(store, 'shop', shop({ words: 'é🦀' })),
    ...[1, 2, 3].map((seed) => saveAs(store, `made-${seed}`, pages(seed))),
  ];
  const saved = files.map((file) => importRecording(store, file));
  let sum = 0;
  for (const [seed, hidden] of WITHOUT.entries())
    sum += (await compareAll(store, saved.map(String), { hidden }, { seed })).events;
  assert.ok(sum > 2000, String(sum));
});

const ANSWERED = { level: 'read', redact: false };
function empty(t, rights = ANSWERED) {
  const store = Store.temporary();
  process.env.C1_PROFILE = allow(store, rights);
  const { call } = harness(store, { typed: true });
  const { ask, end } = serviceOf(store);
  t.after(async () => {
    await end();
    store.remove();
  });
  return { store, call, ask, profile: process.env.C1_PROFILE };
}

test('the open browser is read on with every question', { skip }, async (t) => {
  const { store, call, ask, profile } = empty(t);
  const isSame = async (...question) => {
    const [here, there] = [await ask(...question), await askHere(call, question)];
    assert.deepEqual(compared(here), compared(there), JSON.stringify(question));
    return here;
  };
  const live = { recording: 'live' };
  assert.match((await isSame('overview', live)).error, /^No C1 browser is running/);
  const browser = new OpenBrowser(profile);
  const parts = inParts(pages(3), 6);
  let total = 0;
  for (const [n, part] of parts.entries()) {
    if (n) browser.nextPart();
    const middle = part.length >> 1;
    browser.write(part.subarray(0, middle));
    await isSame('events', { ...live, limit: 500, kind: 'send' });
    browser.write(part.subarray(middle));
    await isSame('overview', live);
    const { result } = await isSame('events', { ...live, limit: 500 });
    assert.ok(result.total >= total);
    total = result.total;
    await isSame('events', { ...live, after: total - 9, limit: 4 });
  }
  assert.ok(total > 100);
  // What is hidden now is hidden in what was read before.
  allow(store, { hidden: ['shop.example'] });
  const { result } = await isSame('events', { ...live, limit: 500 });
  assert.ok(result.total < total);
  allow(store, { level: 'off' });
  assert.match((await isSame('events', live)).error, /turned agents off/);
  allow(store, ANSWERED);
  browser.crash();
  assert.match((await isSame('events', live)).error, /^No C1 browser is running/);
});

test('another program can write into the saved sessions meanwhile', { skip }, async (t) => {
  const { store, call, ask } = empty(t);
  const file = saveAs(store, 'shop', shop({ words: 'a' }));
  const [first, second] = [importRecording(store, file), importRecording(store, file)];
  const totalOf = async (id) => (await ask('events', { id })).result?.total;
  const before = await totalOf(first);
  assert.equal(before, (await call('events', { id: first })).total);
  const [{ id, data }] = store.all('SELECT id, data FROM events WHERE instance=? LIMIT 1', second);
  store.db.exec('BEGIN IMMEDIATE');
  store.insert('events', { instance: first, item: 999, data, place: '[]' });
  assert.equal(await totalOf(first), before); // Not finished yet, and nobody waits for it
  store.db.exec('COMMIT');
  assert.equal(await totalOf(first), before + 1);
  // A row that is not understood is named, and is not left out in silence.
  store.update('events', id, { data: '{"kind":"take"' });
  assert.match((await ask('events', { id: second })).error, new RegExp(`^event ${id}: `));
  assert.match((await ask('events', { id: 77 })).error, /^No instance 77/);
});
test('rows say whose they are, and what is hidden stays hidden', { skip }, async (t) => {
  const { store, ask } = empty(t, { ...ANSWERED, hidden: ['vault.example'] });
  const site = new Site();
  const line = site.script('https://shop.example/a.js', 'function a() {}\nfunction b() {}');
  site.read(line(1), 'Navigator', 'get userAgent', 'x').read(line(2), 'Screen', 'get width', 5);
  const id = importRecording(store, saveAs(store, 'rows', site.end()));
  assert.equal((await ask('overview', { id })).result.id, id); // From its rows
  const { total } = (await ask('events', { id })).result;
  const [event] = store.all('SELECT id FROM events WHERE instance=? LIMIT 1', id);
  for (const place of ['["vault.example"]', '["a.vault.example:8443"]', '["unknown"]', '["no asker"]', null]) {
    store.update('events', event.id, { place });
    assert.equal((await ask('events', { id })).result.total, total - 1, place);
  }
  store.update('events', event.id, { place: '["sent in a private window"]' });
  const { result } = await ask('events', { id });
  assert.deepEqual([result.total, result.private_windows], [total - 1, 'left out, agents never see them']);
  store.update('events', event.id, { place: 'vault.example' });
  assert.match((await ask('events', { id })).error, /does not say whose its events are/);
});

test('the end of a process is told as what it is', { skip }, async (t) => {
  const { store } = empty(t);
  const site = new Site();
  const line = site.script('https://shop.example/a.js', 'function a() {}');
  site.read(line(1), 'Navigator', 'get userAgent', 'x');
  site.add('ProcessGone', { result: 3, value: 0xc0000005 }, { stream: 0, realm: 0 });
  const recording = saveAs(store, 'ends', site.end());
  const [all, found] = askService(store, [
    ['events', { recording, kind: 'crash' }],
    ['events', { recording, text: 'MEMORY that is not' }],
  ]);
  const [{ did, note, data }] = all.result.events;
  const why = 'it crashed, code 0xC0000005, it used memory that is not its own';
  assert.deepEqual([did, note, data], ['the process of the page ended', why, undefined]);
  assert.deepEqual(found.result.events, all.result.events);
});
test('an event that the saved session lacks has no number, and a list goes on behind it', { skip }, async (t) => {
  const { store, ask } = empty(t);
  const id = importRecording(store, saveAs(store, 'made', pages(2))); // With private windows, so its recording answers
  const { result: whole } = await ask('events', { id, limit: 500 });
  assert.ok(whole.events.some(({ event }) => event === undefined));
  const seen = [];
  for (let after = 0; after !== undefined;) {
    const { result } = await ask('events', { id, limit: 1, after });
    seen.push(...result.events);
    after = result.more && Number(/^after: (\d+)$/.exec(result.more)[1]);
  }
  const plain = ({ ms, did }) => [ms, did];
  assert.deepEqual([seen.length, seen.map(plain)], [whole.total, whole.events.map(plain)]);
});
test('what can not be hidden here yet is not told', { skip }, async (t) => {
  const { store, ask } = empty(t);
  const recording = saveAs(store, 'shop', shop({ words: 'a' }));
  for (const rights of [{ redact: true }, { level: 'structure' }, { level: 'structure', redact: true }]) {
    allow(store, rights);
    for (const name of ['events', 'overview'])
      assert.match((await ask(name, { recording })).error, /can not hide contents and secrets here yet/);
  }
  fs.writeFileSync(path.join(process.env.C1_PROFILE, 'C1 agents.json'), '{"hidden":');
  assert.match((await ask('overview', { recording })).error, /nothing is told to agents/);
});
test('a wrong question is refused in the same words', { skip }, async (t) => {
  const { store, call } = empty(t);
  const recording = saveAs(store, 'shop', shop({ words: 'a' }));
  const id = importRecording(store, recording);
  const capture = store.insert('instances', { label: 'a', url: '', started: new Date(0).toISOString(), config: '{}' });
  const long = `https://a.example/${'x'.repeat(40)}…120…y`;
  const inputs = [
    {}, { id, recording }, { recording: '999' }, { id: 999 }, { recording: 'C:/none.c1rec' }, { id: 0 }, { id: 1.5 }, { id: '1' }, { id: String(id) },
    { recording: id }, { recording: '' }, { recording: null }, { recording: store.dir }, { recording: '//host/share/a.c1rec' }, { id: capture },
    { recording: String(capture) }, { recording, limit: 0 }, { recording, limit: 501 }, { recording, limit: '5' }, { recording, after: -1 },
    { recording, kind: 'request' }, { recording, kind: '' }, { recording, text: '' }, { recording, text: 5 }, { recording, text: long },
    { recording, page: true }, { recording, colour: 'red' }, { recording, page: 1e300 }, { recording, text: ['a'] },
  ]; // prettier-ignore
  const questions = inputs.flatMap((input) => [['events', input], ['overview', input]]); // prettier-ignore
  const told = askService(store, questions);
  for (const [n, question] of questions.entries()) {
    const { took: _, ...here } = told[n];
    const there = await askHere(call, question);
    assert.deepEqual(compared(here), compared(there), JSON.stringify(question));
  }
  assert.ok(told.filter(({ error }) => error).length > 30);
});

test('a field that was not read costs its event nothing else, and is counted as missing', { skip }, (t) => {
  const { store } = empty(t);
  const site = new Site('https://münchen.example/');
  site.add('CookieWrite', { api: 'cookieStore.set', name: 'a', value: 'b', result: 1, count: 0, stack: [] });
  const recording = saveAs(store, 'letters', site.end());
  const ask = () => askService(store, [['events', { recording }], ['overview', { recording }]]); // prettier-ignore
  const [{ result }, { result: whole }] = ask();
  assert.equal(result.events.length, 1);
  assert.match(result.events[0].not_read, /^domain: the name in its address has letters that are not read here$/);
  assert.match(JSON.stringify(whole.gaps), /is told without its domain/);
  // It could be the site that is hidden.
  allow(store, { ...ANSWERED, hidden: ['vault.example'] });
  const [{ result: shown }] = ask();
  assert.deepEqual([shown.total, shown.events], [0, []]);
  assert.match(JSON.stringify(ask()[1].result.gaps), /count as hidden/);
});
test('modules of a hidden site are not counted', { skip }, (t) => {
  const { store } = empty(t);
  const site = new Site('https://vault.example/');
  site.add('ScriptCompiled', { script: 5, type: 2, url: 'https://vault.example/a.wasm', source: Buffer.from('\0asm') });
  const recording = saveAs(store, 'module', site.end());
  const ask = () => JSON.stringify(askService(store, [['overview', { recording }], ['events', { recording, kind: 'wasm' }]])); // prettier-ignore
  assert.match(ask(), /WebAssembly modules of which no call was recorded/);
  allow(store, { ...ANSWERED, hidden: ['vault.example'] });
  assert.doesNotMatch(ask(), /WebAssembly|vault/);
});
