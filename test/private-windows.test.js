// Agents never see a page of a private window, also when the setting records them and no site is hidden. A person does,
// and each such page is marked. The recording is made up: test/private-visit.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readBundle } from '../src/bundle.js';
import { isOut, PRIVATE, SENT_IN_PRIVATE } from '../src/hidden-places.js';
import { openRecording } from '../src/opened.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { FROM_FILES } from './every-verb.js';
import { begin, saidBy } from './full-desk.js';
import { PLANTED, SITE, typedAlone, visit } from './private-visit.js';
import { shop } from './shop.js';

const leaksIn = (text) => Object.keys(PLANTED).filter((name) => text.includes(PLANTED[name]));
const said = (list) => JSON.stringify(list);

async function leaksOf(t, typed) {
  const all = await begin(t, { typed, mask: false }, visit());
  const leaks = [];
  const good = new Set();
  for (const [name, inputs] of Object.entries(FROM_FILES)) {
    if (name === 'confirm') continue; // Only a person can.
    for (const input of inputs(all.x)) {
      const { told, text } = await saidBy(all.call, name, input);
      if (!told.error) good.add(name);
      for (const leak of leaksIn(text)) leaks.push(`${name} ${said(input).slice(0, 120)}: ${leak}`);
    }
  }
  return { leaks, good };
}

test('a person is told all of it', async (t) => {
  const { leaks } = await leaksOf(t, false);
  assert.deepEqual([...new Set(leaks.map((l) => l.split(': ').at(-1)))].toSorted(), Object.keys(PLANTED).toSorted());
});

test('no answer to an agent holds anything of a private window', async (t) => {
  const { leaks, good } = await leaksOf(t, true);
  assert.deepEqual(leaks.slice(0, 40), [], `${leaks.length} leaks`);
  assert.ok(good.size > 30, `answers of ${good.size} verbs`);
});

test('the answers say that something is left out, and the ordinary page is told', async (t) => {
  const { call, file, save } = desk(t, { typed: true, mask: false });
  const from = file('visit.c1rec', visit());
  const id = save(from);
  for (const recording of [from, String(id)]) {
    const { events } = await call('events', { recording, limit: 500 });
    assert.ok(events.some((e) => said(e).includes('/login')));
    for (const verb of ['events', 'sensors', 'identity', 'scripts', 'overview', 'follow'])
      assert.equal((await call(verb, { recording })).private_windows, 'left out, agents never see them', verb);
    const { gaps } = await call('ask', { recording, question: 'readers', text: 'cookie' });
    const hidden = gaps.filter(({ what }) => what === 'hidden').map(({ detail }) => detail.text);
    const left = 'private windows are left out, agents never see them: 2 pages, 4 requests, 2 cookies';
    assert.deepEqual(hidden, [left]);
  }
  const other = file('other.c1rec', shop());
  assert.equal((await call('events', { recording: other })).private_windows, undefined);
  assert.ok(
    said(await call('recordings', {})).includes('shop.example'),
    'the session is in the list, with its ordinary page',
  );
  await assert.rejects(call('show', { id }), /private window/);
});

test('what an agent wrote down or searched for before stays as it was in a session without private windows', async (t) => {
  const { call, file, save, store } = desk(t, { typed: true, mask: false });
  const [other, id] = [save(file('other.c1rec', shop())), save(file('visit.c1rec', visit()))];
  assert.ok((await call('show', { id: other })).requests.length);
  const texts = (session) => store.all('SELECT hash FROM scripts WHERE instance=?', session).map((r) => r.hash);
  const theirs = texts(id).filter((hash) => store.get(hash).includes(PLANTED.code));
  assert.equal(theirs.length, 1);
  await assert.rejects(call('body', { hash: theirs[0] }), /private window/);
  for (const hash of texts(other)) assert.ok(await call('body', { hash }));
});

test('a bundle of an agent has nothing that the browser sent while a person typed in a private window', async (t) => {
  // No page of it ran, so the recording may be passed on, without these requests.
  const alone = shop({ extra: typedAlone });
  const { call, file, save, store } = desk(t, { typed: true, mask: false });
  const recording = file('typed.c1rec', alone);
  assert.ok(alone.includes(PLANTED.typed));
  const id = save(recording);
  const looked = await call('search', { text: PLANTED.typed });
  assert.equal(looked.total, 0);
  assert.match(said(looked.not_searched), /private window/);
  assert.equal((await harness(store).call('search', { text: PLANTED.typed })).total, 1);
  const { requests } = await call('show', { id });
  assert.ok(requests.length && !said(requests).includes(PLANTED.typed));
  const made = await call('bundle', { recording });
  assert.match(made.left_out_are, /private windows/);
  const { parts } = readBundle(made.file);
  assert.ok(parts.some((bytes) => bytes.includes('shop.example')));
  assert.ok(!parts.some((bytes) => bytes.includes(PLANTED.typed)));
});

test('a session of private windows alone is in no list of an agent', async (t) => {
  const { store, call, save, file } = desk(t, { typed: true });
  const id = save(file('visit.c1rec', visit()));
  const pages = [{ id: 'FRAME7', url: `https://${SITE}/`, title: '', private: true }];
  store.update('instances', id, { url: pages[0].url, config: JSON.stringify({ live: true, pages }) });
  for (const verb of ['recordings', 'instances']) assert.ok(!said(await call(verb, {})).includes(SITE), verb);
  const person = harness(store).call;
  assert.ok(said(await person('instances', {})).includes(SITE));
});

test('the C1 page gets the private pages with a mark, and an agent does not get them', (t) => {
  const { store, file } = desk(t);
  const from = file('visit.c1rec', visit());
  const pages = (hidden) => openRecording(store, from, hidden).pages.map((p) => [new URL(p.url).host, !!p.private]);
  assert.deepEqual(pages([]).toSorted(), [[SITE, true], ['shop.example', false]].toSorted()); // prettier-ignore
  assert.deepEqual(pages([PRIVATE]), [['shop.example', false]]);
});

test('a file of rights without a hidden site changes nothing about it, and neither does one with a site', async (t) => {
  const { dir, call, file } = desk(t, { typed: true, mask: false });
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  const recording = file('visit.c1rec', visit());
  for (const hidden of [[], ['other.example']]) {
    const rights = { level: 'act', sites: [SITE], hidden, redact: false };
    fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(rights));
    assert.deepEqual(leaksIn(said(await call('events', { recording, limit: 500 }))), []);
  }
});

test('the decision: private things are out for agents, and what nobody knows only while a site is hidden', () => {
  for (const place of [[PRIVATE], ['a.example', PRIVATE], [SENT_IN_PRIVATE]]) {
    assert.equal(isOut(place, []), false);
    assert.equal(isOut(place, [PRIVATE]), true);
    assert.equal(isOut(place, ['b.example', PRIVATE]), true);
  }
  for (const place of [undefined, ['unknown'], ['no asker']]) {
    assert.equal(isOut(place, [PRIVATE]), false);
    assert.equal(isOut(place, ['b.example', PRIVATE]), true);
  }
});
