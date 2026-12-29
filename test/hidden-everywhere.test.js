// No answer of any verb names a site the person has hidden from agents, nor anything that ran there. A page of a shown
// site has a frame of the hidden one, which starts work in the page.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { FROM_FILES } from './every-verb.js';
import { begin, saidBy } from './full-desk.js';
import { planted } from './planted.js';
import { shop } from './shop.js';

const HIDDEN = 'vault.example';
// Each stands in one kind of place only, so that a leak says where it came from.
const PLANTED = {
  address: HIDDEN,
  script: 'vault-app.js',
  function: 'openTheVault',
  code: 'codeInTheVault',
  line: '7393',
  value: 'readInTheVault',
  sent: 'sentFromTheVault',
  answer: 'answeredToTheVault',
  cookie: 'cookieOfTheVault',
  message: 'saidByTheVault',
  redirect: 'onTheWayToTheVault',
};
const frame = { frame: 'FRAME9', top: 'FRAME1' };
const inFrame = { process: 4243, stream: 1, realm: 1 };
const NETWORK = { process: 4294967295, stream: 1, realm: 0 }; // As in shop.js
const line = Number(PLANTED.line);

export function visit() {
  return planted({
    after(site, at) {
      const app = `https://www.${HIDDEN}/${PLANTED.script}`;
      const stack = [{ script: 5, line, column: 3 }];
      const add = (kind, fields) => site.add(kind, fields, inFrame);
      add('StreamBegin', { type: 'page' });
      add('RealmBegin', { url: `https://www.${HIDDEN}/`, origin: `https://www.${HIDDEN}`, path: '0/1', ...frame });
      add('ScriptCompiled', { script: 5, type: 0, url: app, source: `/* ${PLANTED.code} */`, line: 0, column: 0 });
      add('FunctionSeen', { script: 5, line, column: 3, name: PLANTED.function, offset: 1, end: 9 });
      add('Cause', { task: 1, type: 1, name: 'setTimeout', value: line, stack });
      const read = { api: 'Navigator', name: 'get userAgent', value: PLANTED.value, valueKind: 'string' };
      add('ApiCall', { ...read, count: 1, total: 1, stack, cause: 1 });
      site.request(null, `https://www.${HIDDEN}/${PLANTED.sent}`, {
        method: 'POST',
        body: PLANTED.sent,
        answer: PLANTED.answer,
        got: `set-cookie: ${PLANTED.cookie}=1\n`,
      });
      // What the frame said starts work in the page: a reading and a request of the page itself.
      add('MessageSend', { api: 'Window.postMessage', edge: 77, value: PLANTED.message, valueKind: 'string', stack, cause: 1 });
      site.add('MessageReceive', { api: 'Window', edge: 77 });
      site.add('Cause', { task: 900, type: 5, edge: 77 });
      site.read(at(1), 'Navigator', 'get language', 'en-GB', { cause: 900 });
      site.add('RequestStart', { name: 'R.900', url: 'https://shop.example/after', frame: 'FRAME1', stack: at(2), cause: 900 });
      // A function of the frame that the page calls stands in the stack of the page.
      site.add('ScriptSeen', { script: 66, url: app });
      site.add('FunctionSeen', { script: 66, line, column: 3, name: PLANTED.function, offset: 1, end: 9 });
      site.read([{ script: 66, line, column: 3 }, ...at(1)], 'Screen', 'get height', 1080);
      site.read([...at(1), { script: 66, line, column: 3 }], 'Screen', 'get colorDepth', 24);
      hop(site, 901, 'https://shop.example/out', `https://www.${HIDDEN}/${PLANTED.redirect}`);
      hop(site, 902, `https://www.${HIDDEN}/${PLANTED.redirect}`, 'https://shop.example/back');
    },
  });
} // prettier-ignore

// A server sends a request of the page on to another address.
function hop(site, task, from, to) {
  const network = (kind, fields) => site.add(kind, { task, ...fields }, NETWORK);
  site.add('RequestStart', { name: `R.${task}`, url: from, frame: 'FRAME1', stack: [] });
  network('NetworkRequest', { request: `R.${task}`, process: 7, url: from, method: 'GET' });
  network('NetworkResponse', { result: 302, headers: `location: ${to}\nset-cookie: seen=1\n` });
  network('NetworkRequest', { url: to, method: 'GET' });
  network('NetworkRequest', { method: 'GET', headers: `referer: ${from}\n` });
  network('NetworkResponse', { result: 200, headers: 'content-type: text/plain\n' });
  network('NetworkEnd', { result: 0, total: 0, count: 0 });
}

const leaksIn = (text) => Object.keys(PLANTED).filter((name) => text.includes(PLANTED[name]));

function allow(dir, hidden) {
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  const rights = { level: 'read', sites: [], hidden, redact: true };
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(rights));
}

async function leaksOf(t, hidden) {
  const all = await begin(t, { typed: true, mask: true }, visit());
  allow(all.dir, hidden);
  const leaks = [];
  const good = new Set();
  for (const [name, inputs] of Object.entries(FROM_FILES)) {
    if (name === 'confirm') continue; // Only a person can.
    for (const input of inputs(all.x)) {
      const { told, text } = await saidBy(all.call, name, input);
      if (!told.error) good.add(name);
      for (const leak of leaksIn(text)) leaks.push(`${name} ${JSON.stringify(input).slice(0, 120).replace(/[A-Z]:[^"]*/, 'FILE')}: ${leak}`);
    }
  } // prettier-ignore
  return { leaks, good };
}

test('without a hidden site the same calls do show all of it', async (t) => {
  const { leaks } = await leaksOf(t, []);
  assert.deepEqual([...new Set(leaks.map((l) => l.split(': ').at(-1)))].toSorted(), Object.keys(PLANTED).toSorted());
});

test('no answer names the hidden site or what ran there', async (t) => {
  const { leaks, good } = await leaksOf(t, [HIDDEN]);
  assert.deepEqual(leaks.slice(0, 40), [], `${leaks.length} leaks`);
  assert.ok(good.size > 30, `answers of ${good.size} verbs`);
});

test('the page goes on being told, with the word hidden where the other site was', async (t) => {
  const { call, store, save, file, dir } = desk(t, { typed: true, mask: true });
  allow(dir, [HIDDEN]);
  const from = file('visit.c1rec', visit());
  const id = save(from);
  for (const asked of [{ recording: from }, { id }]) {
    const all = await call('events', { ...asked, limit: 500 });
    const events = all.events.filter((e) => JSON.stringify(e).includes('en-GB'));
    assert.equal(events.length, 1, JSON.stringify(asked));
    const { event } = events[0];
    const why = await call('why', asked.id ? { event } : { recording: from, event });
    const steps = why.because.map((step) => step.what ?? step.gap);
    assert.deepEqual(steps.slice(1, 3), ['a message arrived', 'hidden'], JSON.stringify(why));
    assert.ok(why.because.every((step) => step.what !== 'hidden' || Object.keys(step).length === 1));
  }
  // What only the rows of the store could answer is refused, for that session and for no other.
  const other = save(file('other.c1rec', shop()));
  // The person marked a script of each, and one session began on the hidden site.
  store.insert('instances', { url: `https://${HIDDEN}/`, label: 'x', started: '', ended: '2027', config: '{}' });
  const person = harness(store, { mask: false }).call;
  const marked = (await person('scripts', { id })).scripts.filter((s) => /vault-app|collect/.test(s.url));
  for (const { script } of marked) await person('mark', { recording: String(id), script, text: 'look here' });
  assert.equal((await person('marks', {})).total, marked.length);
  assert.ok(marked.length > 1);
  for (const verb of ['marks', 'recordings', 'instances'])
    assert.deepEqual(leaksIn(JSON.stringify(await call(verb))), []);
  assert.ok((await call('marks', {})).total);
  await assert.rejects(call('show', { id }), /hidden from agents/);
  assert.ok((await call('show', { id: other })).requests.length);
  const kept = (session) => store.all('SELECT hash FROM scripts WHERE instance=?', session).map((r) => r.hash);
  const [only, both] = [kept(id).find((h) => !kept(other).includes(h)), kept(other)[0]];
  await assert.rejects(call('body', { hash: only }), /hidden from agents/);
  assert.ok(await call('body', { hash: both }));
  allow(dir, []);
  assert.ok((await call('show', { id })).requests.length, 'shown again, it is told again');
});
