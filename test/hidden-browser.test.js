// While a site is hidden, no verb of the open browser and none that starts one tells an agent anything of it: not of
// its own tab, not of a shown page with a frame of it, and not from what is saved. The verbs that only read recordings
// are in test/hidden-everywhere.test.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readRights } from '../src/channel.js';
import { importRecording } from '../src/import.js';
import { partsIn } from '../src/opened.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { skip, start, until } from './c1-page.js';
import { WITH_BROWSER } from './every-verb.js';

const HIDDEN = 'vault.localhost';
const PLANTED = {
  address: HIDDEN,
  title: 'titleOfTheVault',
  text: 'shownInTheVault',
  code: 'codeInTheVault',
  value: 'readInTheVault',
  cookie: 'cookieOfTheVault',
  sent: 'sentFromTheVault',
  answer: 'answeredToTheVault',
};
const VAULT = `<!doctype html><title>ready ${PLANTED.title}</title><p>${PLANTED.text}</p>
<input aria-label=Name value="${PLANTED.text}"><button onclick="alert('${PLANTED.text}')">Show</button><script>
/* ${PLANTED.code} */ var kept = localStorage.getItem('x') ?? '${PLANTED.value}';
localStorage.setItem('x', '${PLANTED.value}'); localStorage.getItem('x'); document.cookie = 'c=${PLANTED.cookie}';
fetch('/said', { method: 'POST', body: '${PLANTED.sent}' });</script>`;
const page = (more) => `<!doctype html><title>ready shop</title><link rel=icon href="data:,"><p id=out>ready</p>
<input aria-label=Name value=field><button onclick="alert('hello')">Show</button>
<script>var kept = { bytes: [1, 2] }; navigator.userAgent; screen.width; fetch('/shop', { method: 'POST', body: 'x' }); ${more}</script>`;
// The shown page does not know the address, because what it says itself is its own: its server sends the frame on.
const FRAMED = `const f = document.createElement('iframe'); f.src = '/gate'; document.body.append(f);`;

async function serve(t) {
  const server = http.createServer((q, r) => {
    const isVault = q.headers.host.startsWith('vault.');
    if (q.url === '/gate') {
      r.writeHead(302, { location: `http://${HIDDEN}:${q.socket.localPort}/` }).end();
      return;
    }
    r.setHeader('content-type', q.method === 'POST' ? 'text/plain' : 'text/html');
    if (q.method === 'POST') r.end(isVault ? PLANTED.answer : 'fine');
    else r.end(isVault ? VAULT : page(q.url === '/framed' ? FRAMED : ''));
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address();
  return { shop: `http://shop.localhost:${port}/`, vault: `http://${HIDDEN}:${port}/` };
}

// A store of its own, a harness as an agent has it and one as a person has it, and a list of what was told too much.
function desk(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-interface-'));
  const before = process.env.C1_PROFILE;
  process.env.C1_PROFILE = profile; // Never the browser of the person
  const store = Store.temporary();
  const agent = harness(store, { typed: true, mask: false });
  const person = harness(store, { mask: false });
  t.after(async () => {
    await agent.close();
    await person.close();
    store.remove();
    if (before === undefined) delete process.env.C1_PROFILE;
    else process.env.C1_PROFILE = before;
  });
  const leaks = [];
  const seen = []; // What stood around each
  // Gives the answer, or { error }.
  const ask = async (name, input = {}) => {
    const steps = [];
    const told = await agent.call(name, input, (...step) => steps.push(step)).catch((e) => ({ error: e.message }));
    const text = JSON.stringify([told, steps]);
    const words = Object.keys(PLANTED).filter((word) => text.includes(PLANTED[word]));
    if (words.length) {
      leaks.push(`${name} ${JSON.stringify(input).slice(0, 100)}: ${words}`);
      seen.push(...words.map((word) => text.slice(Math.max(text.indexOf(PLANTED[word]) - 400, 0)).slice(0, 800)));
    }
    return told;
  };
  return { profile, store, ask, person: person.call, leaks, seen, takesTab: (name) => !!agent.verbs[name].props.tab };
}

const IN_TAB = [
  ...['tabs', 'look', 'picture', 'show_aim', 'type', 'press', 'scroll', 'wait', 'run', 'click', 'answer', 'move'],
  ...['rules', 'tell', 'tell_no_more', 'stop_at', 'stop_no_more', 'continue', 'keep'],
];
const MAY_FAIL = new Set(['continue']); // There is no stop to go on from
const TABS = [1, 2, 3, 4, 5, 6];

test('the verbs of the open browser', { skip, timeout: 170_000 }, async (t) => {
  const { shop, vault } = await serve(t);
  const d = desk(t);
  const { ask, person, profile, leaks, seen } = d;
  const browser = await start(t, { profile });
  const c1 = await browser.open('chrome://c1/#Agents');
  await until('the choices', () => c1("!!document.querySelector('[data-level=act]')"), Boolean);
  await c1("document.querySelector('[data-level=act]').click()");
  await until('the rights', async () => readRights(profile), (r) => r.pipe && r.level === 'act'); // prettier-ignore
  for (const url of [vault, `${shop}framed`, shop]) await browser.open(url);
  const all = async () => JSON.stringify(await person('events', { recording: 'live', limit: 500 }));
  // Once in its own tab and once in the frame
  const said = (text) => text.split('/said ').length - 1;
  await until('what the hidden site did', all, (text) => said(text) > 1);
  const before = await person('tabs');
  assert.equal(before.filter((tab) => JSON.stringify(tab).includes('localhost')).length, 3);

  const list = "document.querySelector('[data-list=hidden]')";
  await c1(`${list}.querySelector('input').value = '${HIDDEN}'; ${list}.requestSubmit()`);
  await until('the hidden site', async () => readRights(profile), (r) => r.hidden.length === 1 && r.pipe); // prettier-ignore
  const tabs = await ask('tabs');
  const mine = tabs.filter((tab) => JSON.stringify(tab).includes('shop.localhost'));
  assert.equal(mine.length, 1, `the tab with the frame is gone as well: ${JSON.stringify(tabs)}`);
  const [{ tab }] = mine;

  const outline = (await ask('look', { tab, all: true })).outline.text;
  const numberOf = (role) => Number(new RegExp(`\\[(\\d+)\\] ${role}`).exec(outline)[1]);
  const x = { address: shop, button: numberOf('button'), field: numberOf('textbox') };
  const failed = [];
  for (const name of IN_TAB) {
    for (const input of WITH_BROWSER[name](x)) {
      const own = { ...input, ...(d.takesTab(name) && { tab }) };
      const { error } = await ask(name, own);
      if (error && !MAY_FAIL.has(name)) failed.push(`${name}: ${error}`);
    }
    if (!d.takesTab(name)) continue;
    const [input] = WITH_BROWSER[name](x);
    for (const other of TABS.filter((n) => !tabs.some((known) => known.tab === n))) {
      const { error } = await ask(name, { ...input, tab: other });
      assert.ok(error, `${name} says nothing of tab ${other}`);
    }
  }
  assert.deepEqual(failed, []);
  // The agent goes there itself. The answer may repeat the address it gave, and nothing else.
  const known = leaks.length;
  // It has read a page, so an address that is new to it is refused before anybody looks whether it is hidden.
  assert.match((await ask('go', { url: vault })).error, /^Not opened|hidden/);
  assert.match((await ask('go', { url: vault, tab })).error, /^Not opened|hidden/);
  assert.ok(leaks.splice(known).every((leak) => leak.endsWith(': address')));
  const from = performance.now();
  const gone = await ask('go', { url: `${shop}framed` });
  assert.ok(performance.now() - from < 10_000, 'nobody waits for a page that is out of sight');
  assert.equal(gone.loaded, false);
  assert.match(gone.why, /a site that the person has hidden from agents/);
  await until('the frame', all, (text) => said(text) > 2);
  for (const other of TABS) {
    for (const name of ['look', 'run', 'picture']) await ask(name, { ...WITH_BROWSER[name](x)[0], tab: other });
  }

  for (const name of ['browser', 'recordings', 'instances', 'marks', 'notebook']) await ask(name);
  for (const name of ['overview', 'events', 'scripts', 'sensors', 'news', 'follow', 'probe_map', 'identity'])
    await ask(name, { recording: 'live' });
  for (const text of ['Vault', 'localStorage', 'fetch']) await ask('find', { recording: 'live', text });
  const { events } = await ask('events', { recording: 'live', limit: 500 });
  assert.ok(events.some((e) => JSON.stringify(e).includes('/shop')), 'the shown page is told'); // prettier-ignore
  const { events: theirs } = await person('events', { recording: 'live', limit: 500 });
  for (const e of theirs.filter((one) => JSON.stringify(one).includes('ault'))) {
    for (const name of ['why', 'value', 'source', 'follow', 'request'])
      assert.ok((await ask(name, { recording: 'live', event: e.event })).error, `${name} of a hidden event`);
  }
  assert.deepEqual(leaks, [], seen.join('\n\n'));

  // The same visit when it is saved: nothing runs it again, because a replay would do all of it.
  const last = [...partsIn(path.join(profile, 'C1 session')).values()].at(-1);
  const saved = importRecording(d.store, last);
  const { scripts } = await person('show', { id: saved });
  const script = scripts.find((s) => s.kind !== 'wasm').id;
  const { event } = events[0];
  const replayed = { id: saved, saved: String(saved), script, vm: script, login: event, sent: event };
  const answered = new Set();
  for (const [name, inputs] of Object.entries(WITH_BROWSER)) {
    if (IN_TAB.includes(name) || ['go', 'capture', 'watch', 'blame', 'prove', 'simplify'].includes(name)) continue;
    for (const input of inputs({ ...x, ...replayed })) if (!(await ask(name, input)).error) answered.add(name);
  }
  // The first leaves the pages of the hidden site out, the second has nothing to end.
  assert.deepEqual([...answered], ['calls', 'end_replay'], 'every other verb refuses');
  assert.deepEqual(leaks, [], seen.join('\n\n'));
}); // prettier-ignore

test('the verbs that open a page in a browser of their own', { skip, timeout: 170_000 }, async (t) => {
  const { shop } = await serve(t);
  const { store, profile, ask, person, leaks, seen } = desk(t);
  const url = `${shop}framed`;
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden: [HIDDEN] }));
  const [captured] = await ask('capture', { url, headless: true });
  assert.ok(captured.id, JSON.stringify(captured));
  const watched = await ask('watch', { url, seconds: 4, headless: true });
  assert.ok(!watched.error, watched.error);
  await ask('blame', { url, headless: true, seconds: 1 });
  const ids = (await person('instances')).map((i) => i.id);
  assert.equal(ids.length, 2);
  for (const id of ids) {
    const whole = await person('show', { id });
    assert.ok(JSON.stringify(whole).includes(HIDDEN), 'the frame was there');
    const places = JSON.parse(store.instance(id).places).map((site) => site.replace(/:\d+$/, ''));
    const of = (table) => store.all(`SELECT * FROM ${table} WHERE instance=? AND place LIKE '%unknown%'`, id);
    const unknown = ['events', 'scripts', 'requests', 'frames', 'texts'].flatMap(of);
    const about = `instance ${id}: ${JSON.stringify(unknown.slice(0, 5)).slice(0, 2000)}`;
    assert.deepEqual(places.toSorted(), ['shop.localhost', HIDDEN], about);
    for (const name of ['overview', 'events', 'scripts', 'sensors', 'show', 'page', 'calls']) await ask(name, { id });
    for (const { hash } of whole.scripts) await ask('body', { hash });
    for (const request of whole.requests) {
      await ask('request', { id: request.id });
      for (const hash of [request.req_body, request.resp_body].filter(Boolean)) await ask('body', { hash });
    }
    await ask('replay', { id, headless: true });
  }
  const { events } = await ask('events', { id: ids[1] });
  assert.ok(events.some((e) => JSON.stringify(e).includes('/shop')), 'the shown page is told');
  for (const text of ['Vault', 'fetch']) await ask('search', { text });
  assert.deepEqual(leaks, [], seen.join('\n\n'));
}); // prettier-ignore
