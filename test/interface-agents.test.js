// The Agents view and the browser's own way in: what the person chooses holds, and an agent cannot change it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { siteName } from '../interface/agents.js';
import { Cdp } from '../src/cdp.js';
import { readRights } from '../src/channel.js';
import { serve, skip, start, until } from './c1-page.js';

test('a site is named the way people write it', () => {
  assert.equal(siteName(' https://Shop.example/login?x=1 '), 'shop.example');
  assert.equal(siteName('localhost:8080'), 'localhost:8080');
  for (const wrong of ['', '   ', 'file:///C:/x', 'a b']) assert.equal(siteName(wrong), '', wrong);
});

test('the person opens and closes the way in, and an agent cannot reach the settings', { skip, timeout: 60000 }, async t => {
  const home = await serve(t, { '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><p>hello</p>'] });
  const browser = await start(t);
  const c1 = await browser.open('chrome://c1/#Agents');
  await until('the choices', () => c1("document.querySelector('[data-level][aria-checked=true]')?.dataset.level"), x => x === 'read');
  assert.equal(readRights(browser.profile).pipe, undefined, 'no way in before somebody allows it');

  await c1("document.querySelector('[data-level=ask]').click()");
  const { pipe } = await until('the pipe', async () => readRights(browser.profile), r => r.pipe);
  await until('the sites', () => c1("!!document.querySelector('form.add')"), x => x);
  await c1("document.querySelector('form.add input').value = 'https://shop.example/a'; document.querySelector('form.add').requestSubmit()");
  assert.deepEqual((await until('the site', async () => readRights(browser.profile), r => r.sites.length)).sites, ['shop.example']);

  const agent = await Cdp.overPipe(pipe);
  await until('the notice', () => c1("document.getElementById('agent').innerText"), s => /An agent can act/.test(s));
  const { targetInfos } = await agent.send('Target.getTargets');
  const own = targetInfos.find(x => x.url.startsWith('chrome://c1'));
  await assert.rejects(agent.send('Target.attachToTarget', { targetId: own.targetId, flatten: true }), /Not allowed/i);
  const { targetId } = await agent.send('Target.createTarget', { url: `${home}/` });
  const { sessionId } = await agent.send('Target.attachToTarget', { targetId, flatten: true });
  await until('the page', async () => (await agent.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true }, sessionId)).result.value, s => s === 'hello');
  // Neither by going there from a page it may use.
  await agent.send('Page.navigate', { url: 'chrome://settings/' }, sessionId).catch(() => {});
  await assert.rejects(until('the settings', async () => (await agent.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, sessionId)).result.value, s => /settings/.test(s)));

  await c1("document.querySelector('#agent button').click()");
  await agent.closed;
  await until('no pipe', async () => readRights(browser.profile), r => !r.pipe && r.level === 'read');
  await assert.rejects(Cdp.overPipe(pipe), /does not answer/);
  assert.ok(fs.existsSync(path.join(browser.profile, 'C1 agents.json')));
});
