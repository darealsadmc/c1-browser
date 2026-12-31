// No answer of any verb holds a secret of the person, wherever a page has put it. test/secrets-browser.test.js does
// the same for the verbs that need a browser.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { begin, saidBy } from './full-desk.js';
import { FROM_FILES, WITH_BROWSER } from './every-verb.js';
import { leaksIn, planted, SECRETS, SHORT } from './planted.js';
import { HOME, Site } from './shop.js';

test('every verb has arguments here, and none is left from one that is gone', async (t) => {
  const { verbs } = await begin(t);
  const known = Object.keys({ ...FROM_FILES, ...WITH_BROWSER });
  const without = Object.keys(verbs).filter((name) => !known.includes(name));
  assert.deepEqual(without, [], 'add arguments that reach it to test/every-verb.js');
  assert.deepEqual(
    known.filter((name) => !Object.hasOwn(verbs, name)),
    [],
  );
  for (const name of Object.keys(verbs))
    assert.equal(verbs[name].run, undefined, `${name} can only be run through call()`);
});

for (const typed of [true, false]) {
  test(`no answer holds a secret, ${typed ? 'for a model' : 'as plain text'}`, async (t) => {
    const { x, call } = await begin(t, { typed, mask: true });
    const leaks = [];
    const failed = [];
    for (const [name, inputs] of Object.entries(FROM_FILES)) {
      if (typed && name === 'confirm') continue; // Only a person can.
      const list = inputs(x);
      let good = 0;
      for (const input of list) {
        const { told, text } = await saidBy(call, name, input);
        if (!told.error) good++;
        const asked = JSON.stringify(input);
        for (const leak of leaksIn(text)) leaks.push(`${name} ${asked}: ${leak}`);
      }
      if (!good) failed.push(`${name}: ${(await saidBy(call, name, list[0])).told.error}`);
    }
    assert.deepEqual(failed, [], 'arguments that only lead to an error prove nothing');
    assert.deepEqual(leaks.slice(0, 40), [], `${leaks.length} leaks`);
  });
}

test('without the gate the same calls do show every secret', async (t) => {
  const { x, call } = await begin(t, { typed: true, mask: false });
  const [shown, by] = [new Set(), new Set()];
  for (const [name, inputs] of Object.entries(FROM_FILES)) {
    for (const input of inputs(x)) {
      if (['find', 'ask', 'search', 'note', 'revise', 'notebook'].includes(name)) continue; // These hold what was asked.
      for (const leak of leaksIn((await saidBy(call, name, input)).text)) {
        shown.add(leak.split(' as ')[0]);
        by.add(name);
      }
    }
  }
  assert.deepEqual([...shown].toSorted(), Object.keys(SECRETS).toSorted());
  assert.ok(by.size > 12, [...by].join());
});

test('a short secret is hidden where it stands, and the rest of the answer stays', async (t) => {
  const { x, call } = await begin(t, { typed: true, mask: true });
  for (const input of [{ id: x.id }, { id: x.id, api: 'Storage.getItem' }, { id: x.id, api: 'Document.cookie' }]) {
    const { text } = await saidBy(call, 'calls', input);
    for (const secret of Object.values(SHORT)) assert.ok(!text.includes(secret), text);
  }
  const sent = await call('body', { recording: x.file, event: x.login, part: 'sent' });
  assert.match(
    sent.data.text,
    /"user":"ada","password":"<hidden: 19 characters>","card_number":"<hidden: 19 characters>","keep":"visible-word"/,
  );
  assert.equal(sent.hidden_values, 2);
});

test('the command line hides them as well, unless the person says otherwise', async (t) => {
  const { x, dir } = await begin(t);
  const cli = path.join(import.meta.dirname, '../src/cli.js');
  const run = (list, env = {}) =>
    execFileSync(process.execPath, [cli, ...list, '--data', path.join(dir, 'data')], {
      encoding: 'latin1',
      maxBuffer: 1 << 28,
      env: { ...process.env, C1_SECRETS: '', C1_PROFILE: '', ...env },
    });
  const lists = [
    ['calls', String(x.id)],
    ['calls', String(x.id), '--plain'],
    ['show', String(x.id)],
    ['search', SECRETS.stored],
    ['diff', x.captures.join(), '--all'],
    ['notebook', 'shop'],
    ['slice', x.file, 'requests'],
    ['body', x.file, String(x.login), 'sent'],
    ...x.hashes.slice(-3).map((hash) => ['cat', hash]),
  ];
  for (const list of lists) assert.deepEqual(leaksIn(run(list)), [], list.join(' '));
  assert.ok(leaksIn(run(['body', x.file, String(x.login), 'sent'], { C1_SECRETS: '1' })).length > 0);
});

// Found by the verifier: the name of a site is allowed in every answer, and a page chooses the sites it asks.
test('a stored value stays hidden when a page also uses it as the name of a host', async (t) => {
  const { call, file } = desk(t);
  const secret = '9f3ac07be1d24c5588a1';
  const site = new Site();
  const at = site.script(`${HOME}app.js`, 'function look(){}');
  site.read(at(1), 'Storage', 'getItem', secret, { args: [{ value: 'sid', kind: 'string' }] });
  site.request(at(1), `https://${secret}.t.example/`);
  site.message(at(1), `id=${secret}`);
  const answer = await call('events', { recording: file('a.c1rec', site.end()) });
  const told = JSON.stringify(answer);
  assert.match(told, /id=/, 'the message is in the answer');
  assert.ok(!told.includes(`id=${secret}`));
});

// Found by the half with a browser: a capture keeps the answers its page was given, and no recording.
test('what a page keeps is known from the tape of a capture as well', async (t) => {
  const { call, file, save, store } = desk(t, { typed: true, mask: true });
  save([file('visit.c1rec', planted())]);
  fs.rmSync(path.join(store.dir, 'recordings'), { recursive: true });
  const { total, recordings } = await call('search', { text: SECRETS.stored });
  assert.ok(total > 0, 'it stands in there');
  assert.deepEqual(
    leaksIn(JSON.stringify(recordings), { stored: SECRETS.stored, stored_field: SECRETS.stored_field }),
    [],
  );
});
