// A request is read with both halves in sight, and a value the page had read before is marked where the body has it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<title>Request test</title><script src="/a.js"></script>'],
  '/a.js': [
    'text/javascript',
    `const data = { context: { userAgent: navigator.userAgent, list: [1, 2, 3], size: innerWidth + 'x' + innerHeight }, words: 'w'.repeat(400) };
document.cookie = 'agent=' + btoa(navigator.userAgent);
for (let i = 0; i < 40; i++) fetch('/before?' + i);
fetch('/collect?from=test', { method: 'POST', headers: { 'x-agent': navigator.userAgent }, body: JSON.stringify(data) });`,
  ],
  '/collect': ['application/json', '{"ok":true,"next":{"step":2,"from":"https://shop.example/before?3"}}'],
};
const inHalf = (n, what) => `[...document.querySelectorAll('.halves > .tabbed')][${n}].querySelector('${what}')`;
const choose = (n, form) => `(() => { const s = ${inHalf(n, '.forms select')}; s.value = '${form}'; s.onchange(); })()`;
const search = (text) =>
  `(() => { const f = ${inHalf(0, '.code-find')}; f.value = '${text}'; f.oninput(); return f.classList.contains('bad'); })()`;

test(
  'both halves of a request are in sight, and readings are marked in the body',
  { skip, timeout: 90000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t, { args: ['--window-size=1400,900'] });
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Network');
    const text = (n) => c1(`${inHalf(n, '.body-box')}?.innerText`);
    await until(
      'the request',
      () => c1("document.getElementById('view').innerText"),
      (s) => s?.includes('collect'),
    );
    await c1("[...document.querySelectorAll('.row[data-id]')].find(r => r.innerText.includes('collect')).click()");

    const sent = await until(
      'what was sent',
      () => text(0),
      (s) => /userAgent/.test(s),
    );
    assert.match(sent, /"list": \[1, 2, 3\]/, 'a line for every member');
    assert.match(
      await until(
        'the answer',
        () => text(1),
        (s) => /step/.test(s),
      ),
      /"step": 2/,
    );
    const note = await until(
      'the mark',
      () => c1(`${inHalf(0, '.note')}?.textContent`),
      (s) => !!s,
    );
    assert.match(note, /Navigator\.userAgent/);

    // The width and the height together are the value; it has one mark, which takes no room from the text.
    const size = `[...document.querySelectorAll('.halves .note')].find((n) => /innerWidth/.test(n.textContent))?.textContent`;
    await until(
      'both readings in one mark',
      () => c1(size),
      (s) => /^Window\.innerWidth, innerHeight \?/.test(s),
    );
    const wide = await c1(
      `(() => { const s = ${inHalf(0, '.code-scroll')}; return s.scrollWidth - s.clientWidth; })()`,
    );
    assert.ok(wide <= 1, `${wide} px to scroll sideways`);

    // Marks behind a header the page set and behind its cookie, but not behind what the browser writes itself.
    const markOf = (name) =>
      `(() => { const dt = [...document.querySelectorAll('.halves > .tabbed:first-child dt')].find((d) => d.textContent === '${name}');
      return dt && (dt.nextElementSibling.querySelector('.note')?.textContent ?? 'no mark'); })()`;
    for (const name of ['x-agent', 'agent'])
      assert.match(await until(name, () => c1(markOf(name)), (m) => m && m !== 'no mark'), /^Navigator\.userAgent/); // prettier-ignore
    assert.equal(await c1(markOf('User-Agent')), 'no mark');

    // The row stays marked and in sight, also when the list becomes shorter or has other rows.
    const inSight = `(() => { const row = document.querySelector('#view .row[aria-selected="true"]')?.getBoundingClientRect();
    const view = document.getElementById('view').getBoundingClientRect();
    return !!row && row.top >= view.top && row.bottom <= view.bottom; })()`;
    await until(
      'the chosen row',
      () => c1(inSight),
      (is) => is,
    );

    // Beside each other below the list, and the other way round after one press.
    const box = "JSON.stringify(document.getElementById('detail').getBoundingClientRect())";
    const below = JSON.parse(await c1(box));
    assert.ok(below.width > 1000 && below.top > 200, JSON.stringify(below));
    await c1("document.querySelector('.arrange').click()");
    const beside = JSON.parse(await c1(box));
    assert.ok(beside.width < 900 && beside.top < 200, JSON.stringify(beside));
    await c1("document.querySelector('.arrange').click()");

    assert.equal(await c1(search('$.context.userAgent')), false);
    assert.equal(await c1(search('$.context.nothing')), true, 'a path that is not there says so');
    await c1(search(''));
    await c1(choose(0, 'Tree'));
    await until(
      'the tree',
      () => c1(`${inHalf(0, '.whole-tree')}?.innerText`),
      (s) => /userAgent: "Mozilla.*Navigator\.userAgent/s.test(s),
    );

    // An address in a body asks Network for its requests, and no site is opened.
    const tabs = async () => (await browser.targets()).filter((one) => one.type === 'page').length;
    const before = await tabs();
    await c1(`${inHalf(1, '[data-link]')}.click()`);
    await until(
      'the filter',
      () => c1("document.getElementById('find').value"),
      (s) => s === 'url:https://shop.example/before?3',
    );
    assert.equal(await tabs(), before);
    await c1(choose(0, 'Hex'));
    await until(
      'the bytes',
      () => text(0),
      (s) => /7b 22 63 6f/i.test(s),
    );

    // Our own part is one press away, and the mark leads to the reading.
    await c1("[...document.querySelectorAll('.own button')].find((b) => b.textContent.startsWith('Caller')).click()");
    await until(
      'the caller',
      () => c1("document.querySelector('.third')?.innerText"),
      (s) => /a\.js/.test(s),
    );
    await c1(choose(0, 'JSON'));
    await until(
      'the mark again',
      () => c1(`${inHalf(0, '.note')}?.textContent`),
      (s) => !!s,
    );
    await c1(`${inHalf(0, '.note')}.click()`);
    await until(
      'the reading',
      () => c1("document.querySelector('#detail h2')?.textContent"),
      (s) => /userAgent/.test(s),
    );
  },
);

test(
  'an empty table names the filter that emptied it, and a wrong filter is marked',
  { skip, timeout: 60000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t);
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Network');
    const view = () => c1("document.getElementById('view').innerText");
    const filter = (text) =>
      c1(`(() => { const f = document.getElementById('find'); f.value = ${JSON.stringify(text)}; f.oninput({ target: f });
      return [f.getAttribute('aria-invalid'), f.title]; })()`);
    // Only the rows in sight are drawn, and /collect is the last of many.
    const isWhole = (s) => /All 44\b/.test(s) && s.includes('before');
    try {
      await until('the requests', view, isWhole);
    } catch (e) {
      // Whether the recording or the list has lost one can only be told from the recording.
      const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-lost-request-'));
      fs.cpSync(path.join(browser.profile, 'C1 session'), kept, { recursive: true });
      t.diagnostic(`The recording is kept in ${kept}`);
      throw e;
    }

    assert.equal((await filter('/no such text/ kind:send'))[0], 'false');
    const empty = await until('the reason', view, (s) => /No events/.test(s));
    assert.match(empty, /\/no such text\/\s+0\s+kind:send\s+[1-9]/);
    // Events are left, but no request.
    await filter('kind:take');
    await until('the reason in a table', view, (s) => /No requests \(filter kind:take\)/.test(s));

    const [isBad, why] = await filter('/collect(/');
    assert.equal(isBad, 'true');
    assert.match(why, /is not used: .*Unterminated group/);
    await until('everything', view, isWhole);
  },
);

test('in a narrow window the page scrolls and the body does not', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, {
    '/': [
      'text/html',
      '<script>fetch("/collect", { method: "POST", body: JSON.stringify(Array.from({ length: 300 }, (_, n) => ({ n }))) })</script>',
    ],
  });
  const browser = await start(t, { args: ['--window-size=520,900'] });
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Network');
  await until(
    'the request',
    () => c1("document.getElementById('view').innerText"),
    (s) => s?.includes('collect'),
  );
  await c1("[...document.querySelectorAll('.row[data-id]')].find(r => r.innerText.includes('collect')).click()");
  const all = "[...document.querySelectorAll('.whole-body')].find((b) => !b.hidden)";
  await until(
    'the button',
    () => c1(`${all}?.textContent`),
    (s) => /^Show all 902 lines$/.test(s),
  );
  const higher = "(() => { const b = document.querySelector('.body-box'); return b.scrollHeight - b.clientHeight; })()";
  assert.ok((await c1(higher)) > 1000);
  await c1(`${all}.click()`);
  assert.ok((await c1(higher)) <= 1, 'all of it stands in the page');
  // Lines far down are there once the page has scrolled to them.
  await c1("document.getElementById('detail').scrollTop = 12000");
  await until(
    'the lines there',
    () => c1("document.querySelector('.body-box').innerText"),
    (s) => /"n": 21\d/.test(s),
  );
});

test('a question without an answer says why in its place', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Network');
  await until(
    'the request',
    () => c1("document.getElementById('view').innerText"),
    (s) => s?.includes('collect'),
  );
  // These two come back as if the worker could not answer them.
  await c1(`(() => { const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (q, ...more) {
      if (!['flows', 'why'].includes(q?.ask)) return send.call(this, q, ...more);
      setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: { to: q.to, answer: { error: 'no ' + q.ask } } })));
    }; })()`);
  await c1("[...document.querySelectorAll('.row[data-id]')].find(r => r.innerText.includes('collect')).click()");
  for (const [name, said] of [
    ['Values', 'no flows'],
    ['Caller', 'no why'],
  ]) {
    await c1(`[...document.querySelectorAll('.own button')].find((b) => b.textContent.startsWith('${name}')).click()`);
    await until(
      name,
      () => c1("document.querySelector('.third')?.innerText"),
      (s) => s?.includes(said),
    );
  }
});
