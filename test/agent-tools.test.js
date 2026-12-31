// An agent with everything C1 has, over the browser's own pipe: it acts, stops the page at an API, reads why, and lets
// it go on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readRights } from '../src/channel.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': [
    'text/html',
    `<!doctype html><title>t</title><link rel=icon href="data:,"><button onclick="look()">Go</button><p id=out>waiting</p>
<script>function look(){const secret=41+1;const n=navigator.hardwareConcurrency;out.textContent='done '+(n>0)+secret}</script>`,
  ],
};

test(
  'an agent stops a page where it reads something, sees why, and lets it go on',
  { skip, timeout: 90000 },
  async (t) => {
    const home = await serve(t, SITE);
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-interface-'));
    const before = process.env.C1_PROFILE;
    process.env.C1_PROFILE = profile;
    t.after(() => {
      if (before === undefined) delete process.env.C1_PROFILE;
      else process.env.C1_PROFILE = before;
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-store-'));
    const store = new Store(dir);
    t.after(() => {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
    const browser = await start(t, { profile });
    const c1 = await browser.open('chrome://c1/#Agents');
    await until('the choices', () => c1("!!document.querySelector('[data-level=act]')"), Boolean);
    const { call } = harness(store);
    await assert.rejects(call('tabs'), /does not allow agents/);
    await c1("document.querySelector('[data-level=act]').click()");
    await until(
      'the rights',
      async () => readRights(profile),
      (r) => r.pipe && r.level === 'act',
    );

    const { tab } = await call('go', { url: `${home}/` });
    const { stops } = await call('stop_at', { name: 'Navigator.hardwareConcurrency' });
    assert.equal(stops.length, 1);
    const { outline } = await call('look', { tab });
    const element = Number(/\[(\d+)\] button "Go"/.exec(outline.text ?? outline)[1]);
    await call('click', { tab, element });

    const still = await until('the stop', async () => (await call('browser')).stops?.items[0], Boolean);
    assert.ok(Number.isInteger(still.process), JSON.stringify(still));
    await call('continue', { process: still.process });
    assert.equal((await call('wait', { tab, text: 'done true42', seconds: 10 })).found, true);
    assert.equal((await call('stop_no_more', { number: 1 })).stops.length, 0);

    const { tell } = await call('tell', { on: 'take', what: 'canvas' });
    assert.equal(tell.length, 1);
    await until(
      'the rule on the C1 page',
      () =>
        c1(
          "location.hash = '#Breakpoints'; [...document.querySelectorAll('#tabs button')].find(b => b.textContent === 'Breakpoints').click(); document.getElementById('view').innerText",
        ),
      (s) => /canvas/.test(s),
    );
    // Its own deeds stand in the recording, and the person sees them.
    const deeds = async () =>
      (await call('events', { recording: 'live', kind: 'agent', limit: 200 })).events.map((e) => JSON.stringify(e));
    await until('what the agent did', deeds, (l) =>
      ['opened an address', 'pressed the mouse', 'let a page go on'].every((w) => l.some((d) => d.includes(w))),
    );
    await until(
      'the list on the C1 page',
      () =>
        c1(
          "[...document.querySelectorAll('#tabs button')].find(b => b.textContent === 'Agents').click(); document.querySelector('[data-grid=deeds]')?.innerText",
        ),
      (s) => /pressed the mouse/.test(s),
    );
    await call('move', { tab, how: 'close' });
    await until(
      'the closed tab',
      async () => (await call('browser')).pages.items,
      (l) => l.some((p) => p.closed),
    );

    // A hidden site is gone from every answer at once.
    assert.ok((await call('events', { recording: 'live' })).total > 0);
    const site = new URL(home).hostname;
    await c1(
      `document.querySelector('[data-list=hidden] input').value = '${site}'; document.querySelector('[data-list=hidden]').requestSubmit()`,
    );
    await until(
      'the hidden site',
      async () => readRights(profile),
      (r) => r.hidden.length === 1 && r.pipe,
    );
    const model = harness(store, { typed: true });
    const left = await model.call('events', { recording: 'live', limit: 200 });
    assert.ok(!JSON.stringify(left).includes(site), JSON.stringify(left));
    assert.ok((await call('events', { recording: 'live' })).total > left.total, 'the person still sees it');
    await assert.rejects(call('go', { url: `${home}/` }), /hidden/);
    assert.equal((await call('keep')).kept, true);
    // The browser moves the recording when it closes, if this is there.
    await until('the mark', async () => fs.existsSync(path.join(profile, 'C1 session', 'keep')), Boolean);
  },
);
