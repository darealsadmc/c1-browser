// Standing at a call of a recorded page, with the real browser. test/stepper.test.js has the same against a stand-in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { importRecording } from '../src/import.js';
import { partsIn } from '../src/opened.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
  '/s.js': [
    'text/javascript',
    `
let getterRan = 0;
function pack(kind) {
  const state = { kind, list: [1, 2, { deep: 'word' }], bytes: new Uint8Array([1, 2, 255]), get trap() { getterRan++; return 1; } };
  const cores = navigator.hardwareConcurrency;
  const width = screen.width;
  return state.kind + cores + width;
}
const out = [];
for (let i = 0; i < 5; i++) out.push(Date.now());
out.push(pack('a'), pack('b'));
setTimeout(() => { out.push(navigator.language); fetch('/end?ran=' + getterRan, { method: 'POST', body: out.join() }).then(() => { document.title = 'done'; }); }, 200);`,
  ],
  '/end': ['text/plain', 'ok'],
};

function begin(t) {
  const store = Store.temporary();
  const { call, close } = harness(store, { typed: true });
  t.after(async () => {
    await close();
    store.remove();
  });
  return { store, call };
}
const at = (r) => [r.api, r.call];

test(
  'a replay stands at a call, shows what is in variables, and moves on and back',
  { skip, timeout: 100000 },
  async (t) => {
    const home = await serve(t, SITE);
    const { call } = begin(t);
    const [{ id }] = await call('capture', { url: `${home}/`, headless: true });
    const stood = await call('go_to_call', { id, api: 'Screen.width', call: 2 });
    assert.deepEqual(at(stood), ['Screen.width', 2]);
    assert.deepEqual(at(stood.before), ['Navigator.hardwareConcurrency', 2]);
    const [pack] = stood.variables.functions;
    assert.equal(pack.name, 'pack');
    assert.ok(pack.variables.some((v) => v.name === 'state' && v.opens));

    const { data } = await call('open_variable', { path: ['state'] });
    assert.equal(data.properties.find((p) => p.name === 'kind').value, '"b"');
    const deep = await call('open_variable', { path: ['state', 'list', '2'] });
    assert.equal(deep.data.properties.find((p) => p.name === 'deep').value, '"word"');
    assert.equal((await call('open_variable', { path: ['state', 'bytes'] })).data.hex, '0102ff');

    assert.deepEqual(at(await call('step', { how: 'back' })), ['Navigator.hardwareConcurrency', 2]);
    assert.deepEqual(at(await call('step', { how: 'back' })), ['Screen.width', 1]);
    assert.deepEqual(at(await call('step', { how: 'next' })), ['Navigator.hardwareConcurrency', 2]);
    assert.deepEqual(at(await call('go_to_call', { id, api: 'Date.now', call: 4 })), ['Date.now', 4]);
    assert.deepEqual(at(await call('step', { how: 'next' })), ['Date.now', 5]);
    await call('end_replay');
  },
);

test('an event of a recording leads to its call', { skip, timeout: 100000 }, async (t) => {
  const home = await serve(t, SITE);
  const { store, call } = begin(t);
  const browser = await start(t);
  const site = await browser.open(`${home}/`);
  await until(
    'the page',
    () => site('document.title'),
    (s) => s === 'done',
  );
  const folder = path.join(browser.profile, 'C1 session');
  await new Promise((r) => {
    setTimeout(r, 500);
  });
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-kept-'));
  t.after(() => fs.rmSync(kept, { recursive: true, force: true }));
  for (const file of [...partsIn(folder).values()].at(-1)) fs.copyFileSync(file, path.join(kept, path.basename(file)));

  const { events } = await call('events', { recording: kept, text: 'Screen.width' });
  assert.deepEqual(at(await call('go_to_call', { recording: kept, event: events[0].event })), ['Screen.width', 1]);
  const id = importRecording(store, [...partsIn(kept).values()].at(-1));
  const saved = await call('events', { id, text: 'Navigator.language' });
  assert.deepEqual(at(await call('go_to_call', { event: saved.events[0].event })), ['Navigator.language', 1]);
});

test('the C1 page opens variables and goes on to the next call', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  const c1 = await browser.open('chrome://c1/#Breakpoints');
  await c1(
    'import(\'./platform.js\').then(p => p.request(\'rules/\' + encodeURIComponent(\'{"stop":[{"name":"Navigator.hardwareConcurrency"}]}\')))',
  );
  await new Promise((r) => {
    setTimeout(r, 500);
  });
  // It stops while it loads, so nobody can wait for it.
  browser.open(`${home}/`).catch(() => {});
  const detail = () => c1("document.getElementById('detail').innerText");
  await until('the stop', detail, (s) => /state: /.test(s));
  await c1("[...document.querySelectorAll('.tree summary')].find(s => s.textContent.startsWith('state')).click()");
  await until('what is in it', detail, (s) => /kind: "a"/.test(s) && /trap/.test(s));
  await c1("document.querySelector('#stopped [title^=F10]').click()");
  await until('the next call', detail, (s) => /Screen\.width/.test(s));
});
