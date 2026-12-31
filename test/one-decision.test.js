// One function decides whether an agent is told something of a site the person has hidden: isOut() in
// src/hidden-places.js. The store asks it for every row (src/asker.js), so no verb can read one past it.
//
// The tests that read the source know the usual ways to write a guard, and no others. They do not see one that takes
// the function or the list under another name, that is spread over lines or made with a loop, or that stands in a
// folder of src/. The tests that ask every verb with planted words see what gets out, whatever the code looks like.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ANSWER, AnswerWriter } from '../src/answers.js';
import { makeTapes } from '../src/tape.js';
import { planted } from './planted.js';
import { shop } from './shop.js';
import { Recording } from './write-recording.js';
import { desk } from './desk.js';
import { FROM_FILES } from './every-verb.js';
import { begin, saidBy } from './full-desk.js';

const SRC = path.join(import.meta.dirname, '../src');
const HIDDEN = 'vault.example';
const WORDS = ['readInTheVault', 'codeInTheVault', 'sentFromTheVault'];

// Whoever reads the rows of all places, and why that tells nothing.
const WHOLE = {
  'asker.js': 'covers the tables',
  'store.js': 'writes, and copies a session that may be shown as a whole',
  'import.js': 'saves a session',
  'live.js': 'saves a session',
  'held-back.js': 'asks whose a row is, and counts what is left out because no session has its script',
  'capture.js': 'saves a session',
  'event-numbers.js': 'pairs the numbers of a session with its recording, which leaves out by itself',
  'mark-book.js': 'asks whose a marked event is',
  'search-verbs.js': 'makes the index, which leaves out whole recordings',
  'target-index.js': 'makes the index of digests, whose places are read with the rest left out',
  'verbs.js': 'counts rows, finds the session of an event, refuses a row by its place, and collects secrets to hide',
};
const PAST = /\.whole\(\(|\bmain\.(?:\$\{|(?:events|scripts|requests|frames|texts)\b)|store\.db\.prepare/;

test('only the named files read rows past the decision', () => {
  const files = fs.readdirSync(SRC).filter((file) => file.endsWith('.js'));
  const past = files.filter((file) => PAST.test(fs.readFileSync(path.join(SRC, file), 'utf8')));
  assert.deepEqual(past.toSorted(), Object.keys(WHOLE).toSorted());
});

// The answers of the browser stand with the settings of a session, for all its pages and with the address of each.
const TAPES = {
  'replay.js': 'keeps and finds them',
  'stepper.js': 'reads them for a replay, which is refused, and for calls',
  'step-verbs.js': 'calls leaves pages out by their place; the rest replays',
  'go.js': 'replays for the person, in C1',
  'secret-sources.js': 'collects secrets, to hide them',
  'try-script.js': 'replays; its verb asks Sessions first',
  'capture.js': 'replays',
  'experiment.js': 'replays',
  'bundle.js': 'says what a bundle lacks, which is refused before',
  'tape.js': 'has the function',
};
test('only the named files read the recorded answers of a session', () => {
  const reads = (file) => /\b(?:readTapes|tapesOf|tapeOf)\(/.test(fs.readFileSync(path.join(SRC, file), 'utf8'));
  const files = fs.readdirSync(SRC).filter((file) => file.endsWith('.js') && reads(file));
  assert.deepEqual(files.toSorted(), Object.keys(TAPES).toSorted());
});

test('calls tells nothing of the pages of a hidden site, and says that it left them out', async (t) => {
  const { call, dir, store } = desk(t, { typed: true, mask: true });
  const api = 'Navigator.language';
  const said = (value) => ({ api, first: 0, count: 1, kind: ANSWER.latin1, text: Buffer.from(value) });
  const tape = (url, value) => ({ url, worker: false, apis: new Map([['Navigator.language', [said(value)]]]) });
  const pages = [tape('https://shop.example/', 'de'), tape(`https://${HIDDEN}/`, WORDS[0]), tape('about:blank', WORDS[1])];
  const whose = [['shop.example'], ['shop.example', HIDDEN], ['unknown']];
  const config = JSON.stringify({ tape: store.put(makeTapes(pages)), exact: true, tape_places: whose });
  const id = store.insert('instances', { label: 'x', url: 'https://shop.example/', started: '', config });
  const both = async () => [await call('calls', { id }), await call('calls', { id, api })];
  const [before, values] = await both();
  assert.deepEqual([before.pages.length, values.total, values.left_out], [3, 3, undefined]);
  hide(dir, [HIDDEN]);
  const [list, rows] = await both();
  assert.deepEqual([list.pages.map((p) => p.page), list.left_out, rows.total, rows.left_out], [[1], 2, 1, 2]);
  for (const word of [HIDDEN, ...WORDS]) assert.ok(!JSON.stringify([list, rows]).includes(word), word);
  await assert.rejects(call('calls', { id, api, page: 2 }), /Pages left out: 1/);
  store.update('instances', id, { config: JSON.stringify({ ...JSON.parse(config), tape_places: undefined }) });
  const earlier = await call('calls', { id });
  assert.deepEqual([earlier.left_out, earlier.pages], [3, []], 'saved before the places were');
  assert.match(earlier.left_out_are, /saved before C1 wrote down.*open the page again/);
  await assert.rejects(call('calls', { id, api }), /open the page again/);
}); // prettier-ignore

// Who asks something else than "whose is this thing", and what. Everything else goes through isOut() with a place.
const NAMES = {
  'held-back.js': 'mayList(), for the two lists of sessions',
  'library-verbs.js': 'the address where a session began, which is all that the list says of it',
  'verbs.js': 'the same, for the list of instances',
  'target-verbs.js': 'the address where another session began, named beside a script that may be told',
  'code-verbs.js': 'the address of the requests that kept code is for, when an earlier version saved no places',
  'note-verbs.js': 'the site or project a notebook is about',
};
const LISTS = {
  'hidden-places.js': 'isOut()',
  'channel.js': 'where an agent may act, among the sites the person allowed; hidden ones go through isOut()',
  'caution.js': 'the same, before an agent goes somewhere',
  'parties.js': 'which tracker a host belongs to',
};
test('nobody else compares sites with the hidden ones', () => {
  const those = (is) =>
    fs
      .readdirSync(SRC)
      .filter((file) => file.endsWith('.js') && is(fs.readFileSync(path.join(SRC, file), 'utf8')))
      .toSorted();
  const compares = (text) => /import \{[^}]*\bcovers\b[^}]*\} from '\.\/sites\.js'/.test(text);
  assert.deepEqual(those(compares), Object.keys(LISTS).toSorted());
  assert.deepEqual(those((text) => /\.may(?:Name|List)\(/.test(text)), Object.keys(NAMES).toSorted()); // prettier-ignore
  const reads = (text) => /\bhidden(?:\(\))?\.(?:some|includes|find|filter)\(/.test(text);
  assert.deepEqual(those(reads), ['hidden-places.js'], 'a list of hidden sites searched by hand');
});

// What somebody made from sessions says from which places, and is only told when all of them may be.
const MADE = {
  'code-verbs.js': 'checked_code',
  'mark-book.js': 'marks',
  'name-book.js': 'names marks', // Of marks only when the last one was made
  'note-verbs.js': 'notes',
};
test('what is made from sessions is written with its places, by one file each, which asks for them', () => {
  const tables = Object.values(MADE).join(' ').replaceAll(' ', '|');
  const uses = new RegExp(`(?:FROM (?:main\\.)?|(?:insert|update|row)\\(')(${tables})\\b`, 'g');
  const found = {};
  for (const file of fs.readdirSync(SRC).filter((name) => name.endsWith('.js') && name !== 'store.js')) {
    const text = fs.readFileSync(path.join(SRC, file), 'utf8');
    const names = new Set([...text.matchAll(uses)].map(([, table]) => table));
    if (names.size) found[file] = [...names].toSorted().reverse().join(' ');
    if (found[file]) assert.match(text, /mayTellMade\(/, file);
  }
  assert.deepEqual(found, MADE);
});

test('whether a recording holds anything hidden is asked in one place', () => {
  const counts = /\.(?:some|every|find|filter)\([^\n]*\bveiled\b[^\n]*\)[^\n]*\n?[^\n]*throw/;
  const files = fs.readdirSync(SRC).filter((file) => file.endsWith('.js'));
  assert.deepEqual(files.filter((file) => counts.test(fs.readFileSync(path.join(SRC, file), 'utf8'))), []); // prettier-ignore
  const asks = files.filter((file) => fs.readFileSync(path.join(SRC, file), 'utf8').includes('.needsAll('));
  assert.deepEqual(asks, ['library-verbs.js', 'probe-verbs.js', 'sessions.js', 'step-verbs.js']);
});

function withAnswers() {
  const r = new Recording();
  r.add('PartBegin', { value: Date.UTC(2026, 0, 1) }, { process: 0, stream: 0, at: 0 });
  r.add('StreamBegin', { version: 1, type: 'page', result: 1, flags: 1 }, { at: 1, realm: 0 });
  r.add('RealmBegin', { url: 'https://shop.example/', frame: 'F1', top: 'F1', path: '0' }, { at: 1 });
  const tape = new AnswerWriter();
  tape.add({ api: 'Navigator.language', first: 0, count: 1, kind: ANSWER.latin1, text: Buffer.from('de') });
  r.add('Answers', { value: tape.bytes() }, { at: 3 });
  r.add('RingEnd', { count: 0, result: 1, total: 0 }, { stream: 0, realm: 0, at: 5 });
  return r.bytes;
}

// A page of a shown site. A frame of which nobody knows whose it is runs code, reads and sends; the page has the same
// script as the frame.
const visit = () => planted({ after: withFrame });
function withFrame(site) {
  const inFrame = { process: 4243, stream: 1, realm: 1 };
  const add = (kind, fields) => site.add(kind, fields, inFrame);
  const both = { type: 1, url: '', source: 'both()', line: 0, column: 0, stack: [] };
  site.add('ScriptCompiled', { script: 70, ...both });
  add('StreamBegin', { type: 'page' });
  add('RealmBegin', { frame: 'FRAME9', top: 'FRAME1', url: 'about:blank', origin: 'null', path: '0/7/1' });
  add('ScriptCompiled', { script: 5, type: 0, url: '', source: `/* ${WORDS[1]} */`, line: 0, column: 0 });
  add('ScriptCompiled', { script: 6, ...both });
  const read = { api: 'Navigator', name: 'get userAgent', value: WORDS[0], valueKind: 'string', count: 1, total: 1 };
  add('ApiCall', { ...read, stack: [{ script: 5, line: 1, column: 1 }] });
  add('RequestStart', { name: 'R.950', url: 'https://cdn.example/x', frame: 'FRAME9', stack: [] });
  const browser = { process: 4294967295, stream: 1, realm: 0 };
  const network = (kind, fields) => site.add(kind, { task: 950, ...fields }, browser);
  network('NetworkRequest', { request: 'R.950', process: 4243, url: 'https://cdn.example/x', method: 'POST' });
  network('NetworkData', { flags: 1, value: Buffer.from(WORDS[2]) });
  network('NetworkResponse', { result: 200, headers: 'content-type: text/plain\n' });
  network('NetworkEnd', { result: 0, total: 0, count: 0 });
} // prettier-ignore

function hide(dir, hidden) {
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden }));
}
const TABLES = ['events', 'scripts', 'requests', 'frames', 'texts'];

test('no query of an agent sees a row of a hidden place, nor its bytes', (t) => {
  const { store, file, save } = desk(t);
  const id = save([file('visit.c1rec', visit())]);
  const rows = () => Object.fromEntries(TABLES.map((name) => [name, store.all(`SELECT * FROM ${name}`)]));
  const hashOf = (word) =>
    store.all('SELECT hash FROM scripts').find(({ hash }) => store.get(hash).includes(word)).hash;
  const [only, both] = [hashOf(WORDS[1]), hashOf('both()')];
  const whole = rows();
  const { req_body: sent } = whole.requests.find((r) => r.url.includes('cdn.example'));
  assert.equal(store.get(sent).toString(), WORDS[2]);

  store.askedBy(() => [HIDDEN], () => {
    const seen = rows();
    assert.equal(seen.events.length, 0, 'an event also names callers, so it comes from the recording');
    const asked = whole.requests.filter((r) => !r.place.includes('no asker'));
    assert.equal(whole.requests.length - asked.length, 1, 'of one only the network says something');
    assert.equal(seen.requests.length, asked.length - 1);
    assert.equal(seen.scripts.length, whole.scripts.length - 2);
    assert.throws(() => store.get(only), /hidden from agents/);
    assert.throws(() => store.get(sent), /hidden from agents/);
    assert.equal(store.get(both).toString(), 'both()', 'the shown page has the same bytes');
    assert.equal(store.whole(() => store.all('SELECT * FROM scripts')).length, whole.scripts.length);
  }); // prettier-ignore
  assert.deepEqual(rows(), whole, 'nobody else misses anything');
  const places = JSON.parse(store.instance(id).places);
  for (const site of ['cdn.example', 'shop.example', 'unknown']) assert.ok(places.includes(site), site);
});

// Those that can answer from the rows alone, asked with the few calls that name a session or a digest.
const FROM_ROWS = [
  'overview',
  'events',
  'scripts',
  'sensors',
  'why',
  'show',
  'request',
  'body',
  'page',
  'diff',
  'search',
  'calls',
];
const leaksOf = async (all, names = Object.keys(FROM_FILES)) => {
  const leaks = [];
  const answered = new Set();
  for (const name of names) {
    if (name === 'confirm') continue; // Only a person can.
    const isAll = names !== FROM_ROWS;
    for (const input of FROM_FILES[name](all.x).filter((i) => isAll || i.recording === undefined)) {
      const { told, text } = await saidBy(all.call, name, input);
      if (!told.error) answered.add(name);
      const words = WORDS.filter((word) => text.includes(word));
      if (words.length) leaks.push(`${name} ${JSON.stringify(input).slice(0, 90)}: ${words}`);
    }
  }
  return { leaks, answered };
};
const asEarlier = (store) => {
  store.db.exec('UPDATE instances SET places=NULL');
  for (const name of TABLES) store.db.exec(`UPDATE main.${name} SET place=NULL`);
};

test('no verb tells what a frame of nobody known did', async (t) => {
  const all = await begin(t, { typed: true, mask: true }, visit());
  hide(all.dir, []);
  const shown = await leaksOf(all, FROM_ROWS);
  for (const word of WORDS) assert.ok(shown.leaks.join().includes(word), `the same calls do reach ${word}`);
  hide(all.dir, [HIDDEN]);
  assert.deepEqual((await leaksOf(all)).leaks, []);
});

test('a session saved before places were is answered from its recording, or refused with the way out', async (t) => {
  const all = await begin(t, { typed: true, mask: true }, visit());
  const { store, call, dir, x } = all;
  asEarlier(store);
  hide(dir, [HIDDEN]);
  const { leaks, answered } = await leaksOf(all, FROM_ROWS);
  assert.deepEqual(leaks, []);
  for (const verb of ['overview', 'events', 'scripts', 'why']) assert.ok(answered.has(verb), verb);
  const [first] = (await call('events', { id: x.id })).events;
  assert.ok(await call('why', { event: first.event }));
  await assert.rejects(call('show', { id: x.id }), /saved before C1 wrote down.*save it again: import/s);
  const [again] = [await call('show', { id: x.captures[0] }).catch((e) => e.message)];
  assert.match(again, /saved before C1 wrote down.*open the page again/s);
  for (const id of [x.id, x.second]) fs.rmSync(path.join(store.dir, 'recordings', `${id}.c1rec`));
  assert.deepEqual((await leaksOf(all, FROM_ROWS)).leaks, []);
  await assert.rejects(call('events', { id: x.id }), /has no recording/);
  hide(dir, []);
  assert.ok((await call('show', { id: x.id })).requests.length, 'without a hidden site it is told as before');
});

test('what is asked of all sessions says how many were left out, and names no site', async (t) => {
  const { call, dir, save, file, store } = desk(t, { typed: true, mask: true });
  const ids = [1, 2, 3].map((n) => save([file(`shop${n}.c1rec`, shop())]));
  const { events } = await call('events', { id: ids[0], kind: 'send' });
  const { event } = events.find((e) => JSON.stringify(e).includes('POST'));
  const code = 'const decode = (x) => x.split("?"); const encode = (x) => x.join("?");';
  const check = { recording: String(ids[0]), event, part: 'address', code, keep: 'same', by: 'ann' };
  const seen = { recording: String(ids[0]) };
  const all = async () => [
    await call('check_code', check),
    await call('codes', {}),
    await call('codes', { id: 1 }),
    await call('seen_before', seen),
    await call('seen_before', { ...seen, script: 1 }),
  ];
  hide(dir, [HIDDEN]);
  for (const answer of await all()) assert.equal(answer.sessions_left_out, undefined);
  assert.ok((await call('seen_before', seen)).items.every((item) => item.known === 'same'));
  store.db.prepare('UPDATE instances SET places=NULL WHERE id<>?').run(ids[0]);
  store.db.prepare('UPDATE main.scripts SET place=NULL WHERE instance<>?').run(ids[0]);
  store.db.prepare('UPDATE main.requests SET place=NULL WHERE instance<>?').run(ids[0]);
  for (const answer of await all()) {
    assert.equal(answer.sessions_left_out, 2, JSON.stringify(answer).slice(0, 300));
    assert.match(answer.sessions_left_out_are, /saved before C1 wrote that down/);
    assert.ok(!JSON.stringify(answer).includes(HIDDEN));
  }
  assert.ok((await call('seen_before', seen)).items.every((item) => item.known === 'new'));
  hide(dir, []);
  for (const answer of await all()) assert.equal(answer.sessions_left_out, undefined);
});

test('kept code is told by whose requests it was checked on, not by their address', async (t) => {
  const { call, dir, save, file, store } = desk(t, { typed: true, mask: true });
  const id = save([file('visit.c1rec', visit())]);
  const { events } = await call('events', { id, kind: 'send' });
  const { event } = events.find((e) => JSON.stringify(e).includes('cdn.example/x'));
  const code = 'const decode = (x) => x.length; const check = () => true;';
  const kept = await call('check_code', { recording: String(id), event, code, keep: 'length', by: 'ann' });
  assert.equal(kept.saved, 1, JSON.stringify(kept));
  assert.equal((await call('codes', {})).total, 1);
  hide(dir, [HIDDEN]);
  assert.equal((await call('codes', {})).total, 0);
  await assert.rejects(call('codes', { id: 1 }), /No kept code/);
  await assert.rejects(call('check_code', { kept: 1 }), /hidden from agents/);
  store.db.exec('UPDATE checked_code SET place=NULL');
  assert.equal((await call('codes', {})).total, 1, 'an earlier version only kept the address');
});

test('calls tells how to get the pages of an earlier session back, and that works', async (t) => {
  const { call, dir, file, save, store } = desk(t, { typed: true, mask: true });
  const id = save([file('shop.c1rec', withAnswers())]);
  const folder = path.join(store.dir, 'recordings');
  fs.mkdirSync(folder, { recursive: true });
  const kept = path.join(folder, `${id}.c1rec`);
  fs.copyFileSync(path.join(dir, 'shop.c1rec'), kept);
  const { tape_places: _, ...config } = JSON.parse(store.instance(id).config);
  store.update('instances', id, { config: JSON.stringify(config) });
  hide(dir, [HIDDEN]);
  const { left_out_are: why } = await call('calls', { id });
  const { recording } = JSON.parse(/import (\{.*\})/.exec(why)[1]);
  const { recording: again } = await call('import', { recording });
  assert.equal((await call('calls', { id: Number(again) })).pages.length, 1);
});

test('a shown visit answers from its rows while another site is hidden', async (t) => {
  const { call, dir, save, file } = desk(t, { typed: true, mask: true });
  const id = save([file('shop.c1rec', shop())]);
  hide(dir, [HIDDEN]);
  assert.ok((await call('show', { id })).scripts.length);
  hide(dir, ['shop.example']);
  await assert.rejects(call('show', { id }), /hidden from agents/);
});

// What the recorder says when a page takes a frame of another site: the frame first gets an empty document, in the
// process of that site, and nothing says who made it.
test('an empty document that nothing ran in does not hold back the session', async (t) => {
  const { call, dir, save, file, store } = desk(t, { typed: true, mask: true });
  const empty = (site) => {
    const at = { process: 4243, stream: 1, realm: 1 };
    site.add('StreamBegin', { type: 'page' }, at);
    site.add('RealmBegin', { frame: 'FRAME9', top: 'FRAME1', url: 'about:blank', origin: 'null', path: '0/1' }, at);
    site.add('Cause', { task: 1, type: 1, name: 'setTimeout', value: 1, stack: [] }, at);
  };
  const id = save([file('empty.c1rec', planted({ after: empty }))]);
  assert.ok(!JSON.parse(store.instance(id).places).includes('unknown'), store.instance(id).places);
  hide(dir, [HIDDEN]);
  assert.ok((await call('show', { id })).scripts.length);
});
