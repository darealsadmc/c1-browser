// The Agents view and the browser's own way in: what the person chooses holds, and an agent cannot change it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Cdp } from '../src/cdp.js';
import { readRights } from '../src/channel.js';
import { serve, skip, start, until } from './c1-page.js';
import { pageModule } from './page-files.js';

const { siteName } = await pageModule('agents.js');

test('a site is named the way people write it', () => {
  assert.equal(siteName(' https://Shop.example/login?x=1 '), 'shop.example');
  assert.equal(siteName('localhost:8080'), 'localhost:8080');
  for (const same of ['.shop.example', '*.shop.example', 'shop.example.'])
    assert.equal(siteName(same), 'shop.example', same);
  for (const wrong of ['', '   ', 'file:///C:/x', 'a b']) assert.equal(siteName(wrong), '', wrong);
});

test(
  'the person opens and closes the way in, and an agent cannot reach the settings',
  { skip, timeout: 60000 },
  async (t) => {
    const home = await serve(t, {
      '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><p>hello</p>'],
    });
    const browser = await start(t);
    const c1 = await browser.open('chrome://c1/#Agents');
    await until(
      'the choices',
      () => c1("document.querySelector('[data-level][aria-checked=true]')?.dataset.level"),
      (x) => x === 'read',
    );
    const reading = await Cdp.overPipe(
      (
        await until(
          'the pipe',
          async () => readRights(browser.profile),
          (r) => r.pipe,
        )
      ).pipe,
    );
    await assert.rejects(reading.send('Target.getTargets'), /Not allowed/i, 'on read there are no pages to control');
    await until(
      'the notice for one that reads',
      () => c1("document.getElementById('agent').innerText"),
      (s) => /read only/.test(s),
    );
    reading.disconnect();

    await c1("document.querySelector('[data-level=ask]').click()");
    const { pipe } = await until(
      'the new rights',
      async () => readRights(browser.profile),
      (r) => r.pipe && r.level === 'ask',
    );
    await until(
      'the sites',
      () => c1("!!document.querySelector('form.add')"),
      (x) => x,
    );
    await c1(
      "document.querySelector('form.add input').value = 'https://shop.example/a'; document.querySelector('form.add').requestSubmit()",
    );
    assert.deepEqual(
      (
        await until(
          'the site',
          async () => readRights(browser.profile),
          (r) => r.sites.length,
        )
      ).sites,
      ['shop.example'],
    );

    await c1(
      "document.querySelector('[data-list=hidden] input').value = 'bank.example'; document.querySelector('[data-list=hidden]').requestSubmit()",
    );
    await until(
      'the hidden site',
      async () => readRights(browser.profile),
      (r) => r.hidden.length === 1,
    );
    await browser.open(`${home}/`); // Where the person is, an agent may act.

    const agent = await Cdp.overPipe(
      (
        await until(
          'the pipe after the rights became narrower',
          async () => readRights(browser.profile),
          (r) => r.pipe,
        )
      ).pipe,
    );
    await until(
      'the notice',
      () => c1("document.getElementById('agent').innerText"),
      (s) => /agent attached/.test(s),
    );
    const { targetInfos } = await agent.send('Target.getTargets');
    const own = targetInfos.find((x) => x.url.startsWith('chrome://c1'));
    await assert.rejects(
      agent.send('Target.attachToTarget', { targetId: own.targetId, flatten: true }),
      /Not allowed/i,
    );
    const { targetId } = await agent.send('Target.createTarget', { url: `${home}/` });
    const { sessionId } = await agent.send('Target.attachToTarget', { targetId, flatten: true });
    await until(
      'the page',
      async () =>
        (
          await agent.send(
            'Runtime.evaluate',
            { expression: 'document.body.innerText', returnByValue: true },
            sessionId,
          )
        ).result.value,
      (s) => s === 'hello',
    );
    // Neither by going there from a page it may use.
    await agent.send('Page.navigate', { url: 'chrome://settings/' }, sessionId).catch(() => {});
    await assert.rejects(
      until(
        'the settings',
        async () =>
          (await agent.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, sessionId)).result
            .value,
        (s) => /settings/.test(s),
      ),
    );

    await c1("document.querySelector('[data-agent=detach]').click()");
    await agent.closed;
    const after = await until(
      'another pipe',
      async () => readRights(browser.profile),
      (r) => r.pipe && r.pipe !== pipe && r.level === 'read',
    );
    assert.deepEqual(after.hidden, ['bank.example'], 'what is hidden stays hidden');
    await assert.rejects(Cdp.overPipe(pipe), /does not answer/);
    assert.ok(fs.existsSync(path.join(browser.profile, 'C1 agents.json')));
  },
);

test(
  'secrets are redacted until the person turns it off, and an older build says that it cannot',
  { skip, timeout: 60000 },
  async (t) => {
    const browser = await start(t);
    const c1 = await browser.open('chrome://c1/#Agents');
    const chosen = () => c1("document.querySelector('[data-redact][aria-checked=true]')?.dataset.redact");
    await until('the choice', chosen, (x) => x === 'true');
    const { agents } = JSON.parse(
      await c1("import('/platform.js').then(({ request }) => request('state')).then((state) => JSON.stringify(state))"),
    );
    const isKnown = typeof agents.redact === 'boolean';
    t.diagnostic(isKnown ? 'this build knows the setting' : 'this build is from before the setting');
    const rights = await until(
      'the pipe',
      async () => readRights(browser.profile),
      (r) => r.pipe,
    );
    assert.equal(rights.redact, true);
    const agent = await Cdp.overPipe(rights.pipe);
    t.after(() => agent.disconnect());
    const order = `agents/${JSON.stringify({ level: 'act', redact: false })}`;
    await assert.rejects(agent.send('C1.order', { order }), 'an agent cannot set it');

    await c1("document.querySelector('[data-redact=false]').click()");
    if (!isKnown) {
      assert.equal(await c1("document.querySelectorAll('[data-redact]:disabled').length"), 2);
      assert.equal(await chosen(), 'true', 'it shows what holds');
      assert.equal(readRights(browser.profile).redact, true);
      return;
    }
    await until(
      'the file',
      async () => readRights(browser.profile),
      (r) => r.redact === false,
    );
    await until('the view', chosen, (x) => x === 'false');
    assert.equal(readRights(browser.profile).pipe, rights.pipe, 'nobody was cut off');
    await agent.send('C1.order', { order: 'state' });
    await c1("document.querySelector('[data-level=ask]').click()");
    await until(
      'another right',
      async () => readRights(browser.profile),
      (r) => r.level === 'ask' && r.redact === false,
    );
    await c1("document.querySelector('[data-redact=true]').click()");
    await until(
      'on again',
      async () => readRights(browser.profile),
      (r) => r.redact === true,
    );
  },
);

// An old build refuses the order from everybody, so the page has to get a name in first.
test(
  'a person gives a name on the page, and an agent cannot do that on any level',
  { skip, timeout: 60000, todo: 'needs build 52, seen passing there' },
  async (t) => {
    const browser = await start(t);
    const c1 = await browser.open('chrome://c1/#Agents');
    const line = (id, name) => {
      const thing = { kind: 'handler', script: 'a'.repeat(64), start: 1, opcode: '2' };
      return JSON.stringify({
        id,
        do: 'name',
        ...thing,
        name,
        refs: [],
        by: 'test',
        created: '2026-01-01T00:00:00.000Z',
      });
    };
    const order = (text) => `names/${encodeURIComponent(text)}`;
    const fromPage = (what) =>
      c1(`import('/platform.js').then(({ request }) => request(${JSON.stringify(what)}, 'text')).then(String)`);
    await fromPage(order(line('one', 'add')));
    const kept = await fromPage('names/new');
    const [first, ...more] = kept
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.deepEqual([first.name, first.person, more.length], ['add', true, 0]);

    const shown = () => c1("[...document.querySelectorAll('[data-level]')].map((b) => b.dataset.level)");
    const levels = await until('the highest level among them', shown, (names) => names.includes('act'));
    for (const level of levels.filter((name) => name !== 'off')) {
      await c1(`document.querySelector('[data-level=${level}]').click()`);
      const { pipe } = await until(
        `the pipe at ${level}`,
        async () => readRights(browser.profile),
        (r) => r.pipe && r.level === level,
      );
      const agent = await Cdp.overPipe(pipe);
      t.after(() => agent.disconnect());
      await agent.send('C1.order', { order: 'state' });
      await assert.rejects(agent.send('C1.order', { order: order(line(level, 'wrong')) }), level);
    }
    assert.equal(await fromPage('names/new'), kept, 'nothing was added');
  },
);
