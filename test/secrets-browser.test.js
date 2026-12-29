// The verbs that run a browser hide the person's secrets too: a page of our own, in a profile of its own, that keeps,
// sends, shows and calculates with them. test/secrets-everywhere.test.js has the verbs that only read recordings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { readRights } from '../src/channel.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { skip, start, until } from './c1-page.js';
import { WITH_BROWSER } from './every-verb.js';
import { leaksIn, SECRETS } from './planted.js';

const PAGE = `<!doctype html><title>ready ${SECRETS.stored}</title><link rel=icon href="data:,"><p id=out>ready</p>
<input aria-label=Name value="${SECRETS.stored_field}"><button onclick="alert(document.cookie + ' ' + localStorage.getItem('sid'))">Show</button>
<script src=/app.js></script><script src=/vm.js></script>`;
const APP = `var kept;
localStorage.setItem('sid', ${JSON.stringify(SECRETS.stored)});
localStorage.setItem('state', ${JSON.stringify(JSON.stringify({ id: SECRETS.stored_field, theme: 'dark' }))});
document.cookie = 'sid=${SECRETS.cookie}; path=/';
function pack() {
  const kept = { cookie: document.cookie, stored: localStorage.getItem('sid'), state: localStorage.getItem('state') };
  kept.bytes = new TextEncoder().encode(kept.stored);
  const width = screen.width;
  window.kept = kept;
  return { w: width, password: ${JSON.stringify(SECRETS.password)}, again: kept.stored, all: btoa(JSON.stringify(kept)) };
}
document.getElementById('out').textContent = 'ready ' + localStorage.getItem('sid');
fetch('/login', { method: 'POST', body: JSON.stringify(pack()), headers: {
  authorization: 'Bearer ${SECRETS.bearer}', 'x-auth-token': '${SECRETS.token_header}' } });`;
const PROGRAM = `function pack(salt) {
  const s = document.cookie + '|' + localStorage.getItem('sid');
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  navigator.sendBeacon('/sent', '{"h":' + h + ',"jar":"' + s + '","w":' + (screen.width ^ salt) + '}');
  return h;
}`;

async function site(t) {
  const files = {
    '/': ['text/html', PAGE],
    '/app.js': ['text/javascript', APP],
    '/vm.js': ['text/javascript', compile(PROGRAM, { seed: 5 }).source([23])],
  };
  const server = http.createServer((q, r) => {
    const [type, text] = files[q.url] ?? ['application/json', JSON.stringify({ hello: SECRETS.stored })];
    r.setHeader('content-type', type);
    if (q.url === '/') r.setHeader('set-cookie', `srv=${SECRETS.server_cookie}; HttpOnly; Path=/`);
    r.end(text);
  });
  await new Promise((ok) => {
    server.listen(0, '127.0.0.1', ok);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}/`;
}

test(
  'no answer of a verb with a browser holds a secret',
  { skip, timeout: 600000, todo: 'not seen passing yet' },
  async (t) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-interface-'));
    const before = process.env.C1_PROFILE;
    process.env.C1_PROFILE = profile; // Never the browser of the person
    t.after(() => {
      if (before === undefined) delete process.env.C1_PROFILE;
      else process.env.C1_PROFILE = before;
    });
    const store = Store.temporary();
    const { call, close } = harness(store, { typed: true, mask: true });
    const open = harness(store, { mask: false }); // Shows that the calls do reach them
    t.after(async () => {
      await close();
      await open.close();
      store.remove();
    });
    const browser = await start(t, { profile });
    const c1 = await browser.open('chrome://c1/#Agents');
    await until('the choices', () => c1("!!document.querySelector('[data-level=act]')"), Boolean);
    await c1("document.querySelector('[data-level=act]').click()");
    await until(
      'the rights',
      async () => readRights(profile),
      (r) => r.pipe && r.level === 'act',
    );

    const x = { address: await site(t) };
    const learned = {
      async capture([{ id }]) {
        const { scripts } = await open.call('show', { id });
        const numberOf = (name) => scripts.find((s) => s.url.endsWith(name)).id;
        const { events } = await open.call('events', { recording: String(id), kind: 'send' });
        const eventOf = (name) => events.find((e) => JSON.stringify(e).includes(name)).event;
        Object.assign(x, {
          id,
          script: numberOf('app.js'),
          vm: numberOf('vm.js'),
          login: eventOf('/login'),
          sent: eventOf('/sent'),
        });
      },
      look({ outline }) {
        const text = outline.text ?? outline;
        x.button = Number(/\[(\d+)\] button/.exec(text)[1]);
        x.field = Number(/\[(\d+)\] textbox/.exec(text)[1]);
      },
    };
    const [leaks, failed, seen] = [[], [], new Set()];
    for (const [name, inputs] of Object.entries(WITH_BROWSER)) {
      let good = 0;
      let why;
      for (const input of inputs(x)) {
        const began = Date.now();
        const steps = [];
        const told = await call(name, input, (...step) => steps.push(step)).catch((e) => ({ error: e.message }));
        if (told.error) why = told.error;
        else good++;
        for (const leak of leaksIn(JSON.stringify([told, steps])))
          leaks.push(`${name} ${JSON.stringify(input)}: ${leak}`);
        if (/<hidden/.test(JSON.stringify(told))) seen.add(name);
        if (!told.error) await learned[name]?.(told);
        t.diagnostic(`${name} ${told.error ? `failed: ${told.error}` : 'answered'} in ${Date.now() - began} ms`);
      }
      if (!good) failed.push(`${name}: ${why}`);
    }
    // There is no stop to go on from, and no rule that a page would have to break.
    assert.deepEqual(
      failed.filter((f) => !/^continue: /.test(f)),
      [],
      'arguments that only lead to an error prove nothing',
    );
    assert.deepEqual(leaks, []);
    for (const name of ['calls', 'step', 'open_variable', 'payload', 'look', 'run', 'code'])
      assert.ok(seen.has(name), `${name} had something to hide`);
  },
);
