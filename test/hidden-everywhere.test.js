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
import { HIDDEN, PLANTED, visit } from './hidden-visit.js';
import { shop } from './shop.js';

// The line only counts as a number of its own: a time in milliseconds can hold the same digits.
const isLine = new RegExp(String.raw`(?<!\w|\d\.)${PLANTED.line}(?!\w|\.\d)`);
const leaksIn = (text) =>
  Object.keys(PLANTED).filter((name) => (name === 'line' ? isLine.test(text) : text.includes(PLANTED[name])));

test('the planted line is found where it is a line, and not inside a time', () => {
  for (const text of ['"line":7393,', 'app.js:7393:3', 'line 7393.', '[7393]'])
    assert.deepEqual(leaksIn(text), ['line']);
  for (const text of ['"at":1273932.5', '"at":1773935421', '"took":7393.25', '"at":1.7393', 'c7393f'])
    assert.deepEqual(leaksIn(text), [], text);
});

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
  const isTheirs = (hash) => store.get(hash).includes(PLANTED.code);
  assert.equal(kept(id).filter(isTheirs).length, 1);
  await assert.rejects(call('body', { hash: kept(id).find(isTheirs) }), /hidden from agents/);
  for (const hash of [...kept(id), ...kept(other)].filter((h) => !isTheirs(h))) assert.ok(await call('body', { hash }));
  allow(dir, []);
  assert.ok((await call('show', { id })).requests.length, 'shown again, it is told again');
});
