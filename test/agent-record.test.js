// What a recording says about an agent and about closed tabs, and what an agent is not told: sites the person has
// hidden.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { channel, readRights } from '../src/channel.js';
import { deedOf } from '../src/deeds.js';
import { harness } from '../src/verbs.js';
import { covers, siteOf } from '../src/sites.js';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { OpenBrowser } from './open-browser.js';
import { shop } from './shop.js';

const BROWSER = { stream: 0, realm: 0 };
const did = (site, name, details, frame) =>
  site.add('AgentDid', { name, value: JSON.stringify(details), ...(frame && { frame }) }, BROWSER);

function begin(t, extra, rights) {
  const all = desk(t, { typed: true, mask: true });
  const profile = path.join(all.dir, 'data/profile');
  const browser = new OpenBrowser(profile);
  const allow = (r) => fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(r));
  if (rights) allow(rights);
  browser.write(shop({ words: CANARY, extra }));
  return { ...all, profile, allow };
}
const live = { recording: 'live' };

test('a name covers the names under it, and a port only when it is written', () => {
  assert.equal(siteOf('https://Shop.Example.:8443/x'), 'shop.example:8443');
  assert.equal(siteOf('file:///C:/x'), '');
  assert.ok(
    covers(['example.com'], 'www.example.com') &&
      covers(['example.com'], 'example.com:8080') &&
      covers(['example.com:8080'], 'example.com:8080'),
  );
  assert.ok(
    !covers(['example.com'], 'notexample.com') &&
      !covers(['example.com:80'], 'example.com:8080') &&
      !covers(['www.example.com'], 'example.com'),
  );
});

test('what an agent did stands in the recording, apart from what the site did', async (t) => {
  const { call } = begin(t, (site) => {
    did(site, 'Page.navigate', { url: `https://shop.example/${CANARY}` }, site.frame);
    did(site, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: 10.4, y: 20 }, site.frame);
    did(site, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10.4, y: 20 }, site.frame);
    did(site, 'Input.insertText', { text: 'my secret' }, site.frame);
    did(site, 'step', { tool: `why${CANARY}<b>`, note: CANARY });
    site.add('PageClosed', { frame: site.frame }, BROWSER);
  });
  const { total, events } = await call('events', { ...live, kind: 'agent' });
  assert.equal(total, 4, 'the release of the mouse is no deed of its own');
  assert.deepEqual(
    events.slice(0, 3).map((e) => [e.did, e.page]),
    [
      ['an agent opened an address', 1],
      ['an agent pressed the mouse', 1],
      ['an agent typed 9 characters', 1],
    ],
  );
  assert.doesNotMatch(JSON.stringify(events), /my secret/);
  assert.deepEqual(
    outside(events).filter((s) => s.includes(CANARY) && !/asked for/.test(s)),
    [],
  );
  assert.deepEqual(unknownFields(events), []);
  const {
    items: [page],
  } = (await call('browser')).pages;
  assert.ok(page.closed, JSON.stringify(page));
  assert.equal(deedOf('Some.newCommand', 'not json').name, 'did Some.newCommand');
});

test('an agent hears nothing of a hidden site, and the numbers of the rest stay', async (t) => {
  const { call, allow, store } = begin(t);
  const before = await call('events', live);
  assert.ok(before.total > 5);
  allow({ level: 'read', sites: [], hidden: ['collect.example'] });
  const partly = await call('events', live);
  assert.ok(partly.total < before.total);
  assert.doesNotMatch(JSON.stringify(partly), /collect\.example/);
  const first = partly.events[0].event;
  assert.deepEqual(
    partly.events[0],
    before.events.find((e) => e.event === first),
  );

  allow({ level: 'read', sites: [], hidden: ['shop.example'] });
  assert.equal((await call('events', live)).total, 0);
  assert.equal((await call('browser')).pages.total, 0);
  assert.equal((await call('find', { ...live, text: 'canvas' })).total ?? 0, 0);
  for (const s of (await call('scripts', live)).scripts) assert.equal(s.size, 0);
  assert.ok((await harness(store).call('events', live)).total > 5, 'the person still sees it');
});

test('steps go to the browser on every level that has a way in, and never hold up the work', async () => {
  const sent = [];
  let rights = { level: 'read', sites: [] };
  const cdp = {
    send: async (...a) => {
      sent.push(a);
    },
    closed: new Promise(() => {}),
    onEvent() {},
  };
  const open = channel({ rights: () => rights, connect: async () => cdp });
  open.step('why', 'event 3');
  await new Promise(setImmediate);
  assert.deepEqual(sent, [], 'no way in');
  rights = { ...rights, pipe: 'x' };
  open.step('why', 'event 3');
  await new Promise(setImmediate);
  assert.deepEqual(sent, [['C1.order', { order: 'step/{"tool":"why","note":"event 3"}' }]]);
  await assert.rejects(open(), /does not allow agents/);
  rights = { level: 'act', sites: [], hidden: ['bank.example'], pipe: 'x' };
  await assert.rejects((await open()).open('https://www.bank.example/'), /hidden www.bank.example/);
  assert.deepEqual(readRights('Z:/nowhere').hidden, []);
});

test('a question says what the agent looks at, also when it was cut', () => {
  const look = (input) =>
    deedOf('step', JSON.stringify({ tool: 'why', note: JSON.stringify(input).slice(1, 160) })).look;
  assert.deepEqual(look({ recording: 'live', event: 12 }), { recording: 'live', event: 12 });
  assert.deepEqual(look({ recording: 'live', script: 3, line: 4, column: 5 }), { recording: 'live', script: 3, line: 4, column: 5 }); // prettier-ignore
  const long = { recording: 'live', event: 7, question: 'x'.repeat(200) };
  assert.deepEqual(look(long), { recording: 'live', event: 7 });
  assert.equal(look({ recording: 'live', about: '"event":5,"script":6' }), undefined, 'a text is no number');
  // A number at the end that may go on is not known.
  const cut = { recording: 'live', a: 'x'.repeat(118), event: 1234567890 };
  assert.equal(JSON.stringify(cut).slice(1, 160).at(-1) >= '0', true);
  assert.equal(look({ event: 5 }), undefined, 'nobody knows of which recording');
  assert.equal(look({ recording: 'live' }), undefined);
});
