// Requests of which the record of their page is missing or late: left out while a site is hidden, counted, and there
// again as soon as their page is known.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readBundle } from '../src/bundle.js';
import { gapsOf } from '../src/follow.js';
import { readRecording } from '../src/recording.js';
import { Session } from '../src/session.js';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { Recording } from './write-recording.js';

const HIDDEN = ['vault.example'];
const NETWORK = { process: 4294967295, stream: 1, realm: 0 };

function recording() {
  const all = new Recording();
  let task = 0;
  for (const process of [7, 8]) all.add('StreamBegin', { type: 'page' }, { process, at: 1 });
  return {
    get bytes() {
      return all.bytes;
    },
    page(site, process, at, more = {}) {
      const fields = { url: `https://${site}/`, origin: `https://${site}`, frame: 'F1', top: 'F1', path: '0', ...more };
      all.add('RealmBegin', fields, { process, at });
    },
    /** `hops`: the addresses the server sent it on to. */
    request(url, at, { process, hops = [], isCut, body = Buffer.from('the answer') } = {}) {
      task++;
      const network = (kind, fields) => all.add(kind, { task, ...fields }, { ...NETWORK, at });
      network('NetworkRequest', { request: `R.${task}`, ...(process && { process }), url, method: 'GET' });
      for (const next of hops) network('NetworkRequest', { url: next, method: 'GET' });
      if (isCut) return;
      network('NetworkResponse', { result: 200, headers: 'content-type: x/y\n' });
      network('NetworkData', { offset: 0, value: body });
      network('NetworkEnd', { result: 0, total: body.length, count: body.length });
      return `R.${task}`;
    },
    asked: (name, url, process, at) => all.add('RequestStart', { name, url, frame: 'F1', stack: [] }, { process, at }),
    cookie: (url, name, at) =>
      all.add(
        'CookieOutcome',
        { url, source: `${name}=1; Path=/`, result: 1, request: 'R.77' },
        { ...NETWORK, stream: 0, at },
      ),
    script: (url, process, at) =>
      all.add('ScriptCompiled', { script: at, type: 0, url, source: 'f()', line: 0, column: 0 }, { process, at }),
    read(hidden = HIDDEN) {
      const session = new Session({ hidden, places: true });
      session.feed(all.bytes);
      session.end();
      return session;
    },
  };
}
function hide(dir) {
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  const rules = { level: 'read', sites: [], hidden: HIDDEN };
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(rules));
}
const addresses = (session) => session.items.filter((i) => i.kind === 'send').map((i) => i.url);
const details = (session) =>
  gapsOf({ session })
    .filter((g) => g.what === 'hidden')
    .map((g) => g.detail);

test('one that only the network recorded is left out and counted', () => {
  const visit = recording();
  visit.page('shop.example', 7, 5);
  visit.request('https://cdn.example/a', 10, { process: 7 });
  visit.request('https://update.example/', 20);
  const session = visit.read();
  assert.deepEqual(addresses(session), [undefined, undefined]);
  assert.equal(session.bodies.size, 0);
  assert.deepEqual(details(session), ['2 requests left out: no record says which page asked']);
  assert.ok(!session.sites.has('no asker'), 'a session as a whole is not judged by it');

  const all = visit.read([]);
  assert.deepEqual(addresses(all), ['https://cdn.example/a', 'https://update.example/']);
  assert.deepEqual(details(all), []);
  assert.ok(all.placeOf(all.items[0]).includes('no asker'));
});

test('one whose page comes later is told then, with its answer', () => {
  const visit = recording();
  visit.page('shop.example', 7, 5);
  const name = visit.request('https://cdn.example/a', 10, { process: 7 });
  visit.asked(name, 'https://cdn.example/a', 7, 900);
  const session = visit.read();
  const [item] = session.items;
  assert.deepEqual([item.url, item.received, item.done], ['https://cdn.example/a', 10, true]);
  assert.equal(session.bodies.get(item.id).body.toString(), 'the answer');
  assert.deepEqual(details(session), []);
  assert.deepEqual(session.placeOf(item).toSorted(), ['cdn.example', 'shop.example']);
});

test('the document of a page is told with the page, through all addresses it came by', () => {
  const visit = recording();
  visit.request('https://short.example/x', 10, { hops: ['https://shop.example/'] });
  visit.page('shop.example', 7, 500);
  const session = visit.read();
  assert.deepEqual(addresses(session), ['https://short.example/x', 'https://shop.example/']);
  assert.deepEqual(session.items.map((i) => i.page), ['F1', 'F1']); // prettier-ignore
  assert.deepEqual(details(session), []);
});

test('the next address of a request of a hidden page is not told either', () => {
  const visit = recording();
  visit.page('vault.example', 8, 5);
  const url = 'https://cdn.example/secret';
  visit.asked('R.1', url, 8, 9);
  visit.request(url, 10, { process: 8, hops: ['https://other.example/secret'] });
  visit.page('shop.example', 7, 5, { frame: 'F2', top: 'F2' });
  assert.deepEqual(addresses(visit.read()), [undefined, undefined]);
  assert.equal(addresses(visit.read([])).length, 2);
});

test('a cookie whose request is not in the recording is left out and counted', () => {
  const visit = recording();
  visit.page('shop.example', 7, 5);
  visit.cookie('https://cdn.example/', 'nameless', 20);
  const session = visit.read();
  assert.deepEqual(session.items.map((i) => i.name), ['']); // prettier-ignore
  assert.deepEqual(details(session), ['1 cookie left out: no record says which request set it']);
  const all = visit.read([]);
  assert.deepEqual(all.items.map((i) => i.name), ['nameless']); // prettier-ignore
  assert.ok(all.placeOf(all.items[0]).includes('no asker'));
});

test('a script that is left out just before its tab goes to a hidden site is counted', () => {
  const visit = recording();
  visit.page('shop.example', 7, 5);
  visit.page('vault.example', 8, 1000);
  visit.script('https://shop.example/a.js', 7, 900); // Of another process, so it can stand behind
  const session = visit.read();
  assert.ok(session.scripts.every((s) => s.veiled));
  assert.deepEqual(details(session), ['1 script of shown pages left out, just before their tab went to a hidden site']);
});

test('a bundle leaves them out and says how many', async (t) => {
  const { call, dir, file } = desk(t, { typed: true, mask: false });
  const visit = recording();
  visit.page('shop.example', 7, 5);
  const url = 'https://cdn.example/known';
  visit.asked('R.1', url, 7, 9);
  visit.request(url, 10, { process: 7 });
  visit.request('https://cdn.example/nameless', 20, { process: 7, isCut: true });
  visit.cookie('https://cdn.example/', 'nameless', 30);
  const from = file('visit.c1rec', visit.bytes);
  const textOf = async () => {
    const { file: to, ...said } = await call('bundle', { recording: from });
    const { parts } = readBundle(to);
    fs.rmSync(to);
    return { said, text: `${JSON.stringify(said)}${parts[0].toString('latin1')}`, parts };
  };
  const all = await textOf();
  assert.match(all.text, /nameless/);
  assert.equal(all.said.left_out, undefined);
  hide(dir);
  const some = await textOf();
  assert.equal(some.said.left_out, 2);
  assert.doesNotMatch(some.text, /nameless/);
  assert.match(some.text, /known/);
  const problems = ({ parts }) => readRecording(parts[0]).problems;
  assert.deepEqual(problems(some), problems(all), 'nothing counts as lost');
});

test('ghidra lists no program of one, also in a recording that is only a file', async (t) => {
  const { call, dir, file } = desk(t, { typed: true, mask: false });
  const visit = recording();
  visit.page('shop.example', 7, 5);
  const body = Buffer.from('dex\n035\0 and more');
  const url = 'https://cdn.example/known.dex';
  visit.asked('R.1', url, 7, 9);
  visit.request(url, 10, { process: 7, body });
  visit.request('https://cdn.example/nameless.dex', 20, { process: 7, body });
  const program = file('visit.c1rec', visit.bytes);
  const all = await call('ghidra', { program });
  assert.equal(all.total, 2);
  const [nameless] = all.rows.filter((row) => JSON.stringify(row).includes('nameless'));
  assert.ok(await call('ghidra', { program, request: nameless.request }));
  hide(dir);
  const some = await call('ghidra', { program });
  assert.equal(some.total, 1);
  assert.doesNotMatch(JSON.stringify(some), /nameless/);
  await assert.rejects(call('ghidra', { program, request: nameless.request }), /no request/);
});

test('news tells a request when its page is known, once', async (t) => {
  const { call, dir } = desk(t, { typed: true, mask: false });
  const profile = path.join(dir, 'data/profile');
  const browser = new OpenBrowser(profile, { started: new Date(Date.now() - 5000) });
  hide(dir);
  const visit = recording();
  const url = 'https://cdn.example/a';
  visit.page('shop.example', 7, 5);
  const name = visit.request(url, 10, { process: 7 });
  visit.page('shop.example', 7, 400, { frame: 'F2', top: 'F2' });
  let written = 0;
  const news = async () => {
    browser.write(visit.bytes.subarray(written));
    written = visit.bytes.length;
    return JSON.stringify((await call('news')).requests ?? null);
  };
  assert.equal(await news(), 'null');
  visit.asked(name, url, 7, 500);
  visit.page('shop.example', 7, 900, { frame: 'F3', top: 'F3' });
  assert.match(await news(), /cdn\.example/);
  assert.equal(await news(), 'null');
});
