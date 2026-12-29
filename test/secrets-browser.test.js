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
import { importRecording } from '../src/import.js';
import { partsIn } from '../src/opened.js';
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

const REST = 100_000; // A part stops here, so that a slow computer and a verb that hangs can be told apart.
const ONE = 90_000; // and a single verb here
const tell = (words) => process.env.C1_TEST_LOG && fs.appendFileSync(process.env.C1_TEST_LOG, `${words}\n`);
const inTime = (work, ms) => {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(`no answer after ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

// A store of its own, a harness as an agent has it, and one that shows whether the calls do reach the secrets.
function desk(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-interface-'));
  const before = process.env.C1_PROFILE;
  process.env.C1_PROFILE = profile; // Never the browser of the person
  const store = Store.temporary();
  const agent = harness(store, { typed: true, mask: true });
  const open = harness(store, { mask: false });
  t.after(async () => {
    await agent.close();
    await open.close();
    store.remove();
    if (before === undefined) delete process.env.C1_PROFILE;
    else process.env.C1_PROFILE = before;
  });
  const takesTab = (name) => !!agent.verbs[name].props.tab;
  return { profile, store, call: agent.call, open: open.call, takesTab };
}

// What a part needs before its first verb. Each gives what the arguments in every-verb.js ask for.
const NEEDS = {
  async address(t) {
    return { address: await site(t) };
  },
  async capture(t, d) {
    const x = await NEEDS.address(t);
    const [{ id }] = await d.open('capture', { url: x.address, headless: true, functions: true });
    return { ...x, ...(await scriptsOf(d, id)) };
  },
  // The browser of a person with C1's page in it, where an agent may act.
  async browser(t, d) {
    const x = await NEEDS.address(t);
    const browser = await start(t, { profile: d.profile });
    const c1 = await browser.open('chrome://c1/#Agents');
    await until('the choices', () => c1("!!document.querySelector('[data-level=act]')"), Boolean);
    await c1("document.querySelector('[data-level=act]').click()");
    const mayAct = (r) => r.pipe && r.level === 'act';
    await until('the rights', async () => readRights(d.profile), mayAct);
    const page = await browser.open(x.address);
    const isReady = (title) => title.startsWith('ready');
    await until('the page', () => page('document.title'), isReady);
    const tabs = await d.open('tabs');
    x.tab = tabs.find((tab) => JSON.stringify(tab).includes(x.address)).tab;
    return x;
  },
  // A capture keeps no recording of the engine, so the visit in that browser is saved.
  async saved(t, d) {
    const x = await NEEDS.browser(t, d);
    const sends = async (recording) => (await d.open('events', { recording, kind: 'send', limit: 100 })).events;
    const isThere = (list) => ['/login', '/sent'].every((name) => JSON.stringify(list).includes(name));
    await until('both requests', () => sends('live'), isThere);
    const last = [...partsIn(path.join(d.profile, 'C1 session')).values()].at(-1);
    x.saved = String(importRecording(d.store, last));
    const events = await sends(x.saved);
    const eventOf = (name) => events.find((e) => JSON.stringify(e).includes(name)).event;
    return { ...x, login: eventOf('/login'), sent: eventOf('/sent') };
  },
  // The same with the scripts of that recording.
  async savedScripts(t, d) {
    const x = await NEEDS.saved(t, d);
    return { ...x, ...(await scriptsOf(d, x.saved)) };
  },
};
async function scriptsOf(d, id) {
  const { scripts } = await d.open('show', { id });
  const numberOf = (name) => scripts.find((s) => s.url.endsWith(name)).id;
  return { id, script: numberOf('app.js'), vm: numberOf('vm.js') };
}
const LEARNED = {
  look: ({ outline }) => {
    const text = outline.text ?? outline;
    return { button: Number(/\[(\d+)\] button/.exec(text)[1]), field: Number(/\[(\d+)\] textbox/.exec(text)[1]) };
  },
};

// Verbs that can be tried together within two minutes. `sees` are those that had something to hide.
const PARTS = {
  capture: { needs: 'address', verbs: ['capture', 'watch'], sees: [] },
  blame: { needs: 'address', verbs: ['blame'], sees: [] },
  captured: {
    needs: 'capture',
    verbs: ['code', 'calls', 'deobfuscate', 'check_readable'],
    sees: ['calls', 'code', 'check_readable'],
  },
  replays: { needs: 'capture', verbs: ['replay', 'what_if', 'test'], sees: [] },
  traces: { needs: 'capture', verbs: ['taint', 'trace'], sees: [] },
  parts: { needs: 'capture', verbs: ['compare_code', 'prove', 'simplify'], sees: [] },
  extracted: { needs: 'saved', verbs: ['extract'], sees: [] },
  tried: { needs: 'savedScripts', verbs: ['try_script'], sees: [] },
  vm: { needs: 'capture', verbs: ['vm'], sees: ['vm'] },
  stops: {
    needs: 'capture',
    verbs: ['go_to_call', 'open_variable', 'step', 'end_replay'],
    sees: ['step', 'open_variable'],
  },
  payload: { needs: 'saved', verbs: ['payload'], sees: ['payload'] },
  rebuilt: { needs: 'saved', verbs: ['rebuild'], sees: [] },
  page: {
    needs: 'browser',
    verbs: [
      ...['tabs', 'go', 'look', 'picture', 'show_aim', 'type', 'press', 'scroll', 'wait', 'run', 'click', 'answer'],
      ...['move', 'rules', 'tell', 'tell_no_more', 'stop_at', 'stop_no_more', 'continue', 'keep'],
    ],
    sees: ['look', 'run'],
  },
};
// There is no stop to go on from.
const MAY_FAIL = new Set(['continue']);

test('every verb with a browser is in a part', () => {
  const inParts = Object.values(PARTS).flatMap((part) => part.verbs);
  assert.deepEqual(inParts.sort(), Object.keys(WITH_BROWSER).sort());
});

for (const [part, { needs, verbs, sees }] of Object.entries(PARTS)) {
  test(`no secret in: ${part}`, { skip, timeout: 170_000 }, async (t) => {
    const d = desk(t);
    const began = Date.now();
    const left = () => REST - (Date.now() - began);
    const [leaks, failed, seen, notRun] = [[], [], new Set(), [...verbs]];
    const x = await inTime(NEEDS[needs](t, d), REST).catch((error) => {
      throw new Error(`${needs}: ${error.message}. Not run: ${notRun.join(', ')}`);
    });
    tell(`${part}: ready after ${Date.now() - began} ms`);
    for (const name of verbs) {
      if (left() < 0) break;
      notRun.shift();
      const { good, why, hangs } = await tried(name);
      if (!good && !MAY_FAIL.has(name)) failed.push(`${name}: ${why}`);
      if (hangs) break; // Whatever it left behind would disturb the next.
    }
    assert.deepEqual({ leaks, failed, notRun }, { leaks: [], failed: [], notRun: [] });
    for (const name of sees) assert.ok(seen.has(name), `${name} had something to hide`);

    async function tried(name) {
      let [good, why] = [0];
      for (const given of WITH_BROWSER[name](x)) {
        const input = { ...given, ...(d.takesTab(name) && { tab: x.tab }) };
        const at = Date.now();
        const steps = [];
        const work = call(name, input, steps);
        const told = await inTime(work, Math.min(ONE, Math.max(left(), 5000))).catch((e) => ({ error: e.message }));
        for (const leak of leaksIn(JSON.stringify([told, steps])))
          leaks.push(`${name} ${JSON.stringify(input)}: ${leak}`);
        if (/<hidden/.test(JSON.stringify(told))) seen.add(name);
        tell(`${name} ${told.error ? `failed: ${told.error}` : 'answered'} in ${Date.now() - at} ms`);
        if (told.error) why = told.error;
        else good++;
        if (/^no answer after/.test(told.error)) return { good: 0, why, hangs: true };
        if (!told.error) Object.assign(x, LEARNED[name]?.(told));
      }
      return { good, why };
    }
    function call(name, input, steps) {
      return d.call(name, input, (...step) => steps.push(step));
    }
  });
}
