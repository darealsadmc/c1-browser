// The level on which an agent sees structure, counts and digests: no word of a page is in any answer of any verb.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { harness } from '../src/verbs.js';
import { ALLOWED, Withheld } from '../src/without-contents.js';
import { desk } from './desk.js';
import { FROM_FILES } from './every-verb.js';
import { begin, saidBy } from './full-desk.js';
import { skip } from './hook.js';
import { planted } from './planted.js';

const SOURCE = path.join(import.meta.dirname, '../src');
const own = fs.readdirSync(SOURCE).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(SOURCE, f), 'utf8')).join('\n'); // prettier-ignore
const wordsIn = (text) => new Set(text.match(/[A-Za-z][\w$-]{4,}|\d{5,}/g));
const ours = wordsIn(own);
// Names of the browser that C1 passes on as they are recorded.
const BROWSERS = ['HTMLCanvasElement'];

const NUMBER = 48151623;
const ODD = ['zebraFunction', 'quokkaUrl', 'narwhalHeader', 'okapiCookie', 'tapirGlobal', 'ibexArgument', 'lemurTitle'];
// A page that puts its own words wherever a page can.
const visit = () =>
  planted({
    before(site, at) {
      const code = `function ${ODD[0]}(){ return ${ODD[4]} }`;
      const own = site.script(`https://${ODD[1]}.example/x.js`, code);
      site.read(own(1), 'Window', `get ${ODD[4]}`, NUMBER);
      site.read(own(1), ODD[4], ODD[0], ODD[6], { args: [{ value: ODD[5], kind: 'string' }, { value: 'x', kind: 'string' }] }); // prettier-ignore
      site.cookie(at(1), `${ODD[3]}=${NUMBER}; path=/`);
      site.message(own(1), `${ODD[5]} says Event ${NUMBER} has no known callers`);
      site.request(own(1), `https://shop.example/${ODD[1]}?${ODD[5]}=${NUMBER}`, {
        method: 'POST',
        body: JSON.stringify({ [ODD[4]]: { [ODD[0]]: ODD[6] } }),
        headers: `${ODD[2]}: ${NUMBER}\n`,
        answer: `<title>${ODD[6]}</title>`,
      });
    },
  });

test('no word of a page is in an answer of any verb', async (t) => {
  const bytes = visit();
  const { x, store } = await begin(t, { typed: true, mask: false }, bytes);
  const foreign = [...wordsIn(bytes.toString('latin1'))].filter((w) => !ours.has(w) && !BROWSERS.includes(w));
  for (const word of [...ODD, String(NUMBER)]) assert.ok(foreign.includes(word), word);
  const wordsOf = (text) => {
    const said = wordsIn(text);
    return foreign.filter((w) => said.has(w));
  };
  const [all, bare] = [harness(store, { typed: true, mask: false }), harness(store, { typed: true, structure: true })];
  // Somebody who sees everything has written it down.
  await all.call('note', { target: 'shop', text: `${ODD.join(' ')} ${NUMBER}` });
  await all.call('name', { recording: x.file, script: 1, functions: [`1:1=${ODD[0]}: ${ODD[1]}`], by: ODD[2] });
  const [leaks, failed, shown] = [[], [], new Set()];
  for (const [name, inputs] of Object.entries(FROM_FILES)) {
    if (name === 'confirm') continue; // Only a person can.
    let good = 0;
    for (const input of inputs(x)) {
      const { told, text } = await saidBy(bare.call, name, input);
      if (!told.error) good++;
      const asked = JSON.stringify(input);
      for (const word of wordsOf(text)) if (!asked.includes(word)) leaks.push(`${name} ${asked}: ${word}`);
      if (ALLOWED.has(name) && wordsOf((await saidBy(all.call, name, input)).text).length) shown.add(name);
    }
    if (ALLOWED.has(name) !== good > 0) failed.push(`${name}: ${good} answers`);
  }
  assert.deepEqual(failed, [], 'what is allowed answers, and what is not refuses');
  assert.deepEqual(leaks.slice(0, 30), [], `${leaks.length} leaks`);
  assert.ok(shown.size > 15, `the same questions show them on other levels: ${[...shown]}`);
});

test('structure is still there: causes, counts, and which texts are equal', async (t) => {
  const { x, store } = await begin(t, { typed: true });
  const { call, verbs } = harness(store, { typed: true, structure: true });
  assert.equal(verbs.body, undefined, 'not in the list of tools');
  const { events } = await call('events', { recording: x.file, limit: 500 });
  const sent = events.filter((e) => e.method);
  assert.ok(sent.length > 2 && sent.every((e) => /^<\d+ characters, [0-9a-f]{12}>$/.test(e.data.url)));
  const again = (await call('events', { id: x.id, kind: 'send', limit: 500 })).events;
  assert.deepEqual(again.map((e) => e.data.url), sent.map((e) => e.data.url), 'the same in another recording'); // prettier-ignore
  assert.ok(events.some((e) => e.api === 'Document.cookie'));
  const why = await call('why', { recording: x.file, event: x.login });
  assert.ok(why.because.length > 0);
  assert.ok(events.every((e) => !e.who || e.who.line >= 0));
  const { allowed } = await call('start');
  assert.equal(allowed.level, 'structure');
  assert.match(allowed.note, /digests/);
});

test('nothing can be spelled out letter by letter', async (t) => {
  const { x, store } = await begin(t, { typed: true });
  const { call } = harness(store, { typed: true, structure: true });
  await assert.rejects(
    call('value', { recording: x.file, event: x.login, offset: 1, length: 1 }),
    /value shows contents/,
  );
  await assert.rejects(call('events', { recording: x.file, text: 'sid' }), /events cannot take text here/);
  await assert.rejects(call('events', { recording: 'no zebra' }), (e) => !e.message.includes('zebra'));
  await assert.rejects(call('why', { recording: x.file, event: 99999 }), /has no event 99999$/);
  const { answer, words } = Object.fromEntries(['answer', 'words'].map((k) => [k, (...o) => new Withheld(store.dir)[k](...o)])); // prettier-ignore
  assert.deepEqual(answer({ source: 'untrusted_value', value: '1920' }), {
    source: 'untrusted_value',
    value: '<4 characters>',
  });
  assert.deepEqual(answer({ source: 'untrusted_value', value: 1920 }), {
    source: 'untrusted_value',
    value: '<number>',
  });
  assert.match(words('Event 7 has 3 known callers'), /^Event .* has .* known callers$/);
  assert.match(words('has a page that says anything it wants to say'), /^<45 characters>$/);
  const other = new Withheld(desk(t).store.dir);
  const long = 'quokkas sleep below lemon trees'; // No word that C1 itself says, since those are shown
  assert.notEqual(other.answer(long), answer(long), 'every store has its own key');
});

test('the person can choose it in C1, and it counts from the next answer on', async (t) => {
  const { x, call, dir } = await begin(t, { typed: true });
  const file = path.join(dir, 'data/profile/C1 agents.json');
  assert.ok(await call('body', { hash: x.hashes[0] }));
  fs.writeFileSync(file, JSON.stringify({ level: 'structure', sites: [], hidden: [] }));
  await assert.rejects(call('body', { hash: x.hashes[0] }), /body shows contents/);
  const { pages } = await call('overview', { recording: x.file });
  assert.match(pages[0].url.text ?? pages[0].url.url ?? '', /^<\d+ characters/);
});

test('a VM keeps its numbers of steps and opcodes, and loses its code', { skip }, async (t) => {
  const { store, file } = desk(t);
  const source = `function f(a) {
    let s = 'zebra' + a;
    for (let i = 0; i < 5; i++) { s = s + s.charCodeAt(i); }
    Symbol.for(s);
    return s; }`;
  const recording = file('vm.js', compile(source, { seed: 3 }).source(['quokka']));
  const { call } = harness(store, { typed: true, structure: true });
  for (const show of ['summary', 'opcodes', 'listing', 'code', 'values', 'state', 'sent']) {
    const text = JSON.stringify(await call('vm', { recording, show }));
    assert.doesNotMatch(text, /zebra|quokka|r\[|r\d+ =/, show);
  }
  assert.ok((await call('vm', { recording })).steps > 3);
});
