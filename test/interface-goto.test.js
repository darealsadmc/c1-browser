// The box that goes everywhere, and the way back to where somebody was.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<title>Go to test</title><script src="/pack.js"></script>'],
  '/pack.js': [
    'text/javascript',
    `function sealed(value) {\n  return value + navigator.hardwareConcurrency;\n}\nfetch('/collect', { method: 'POST', body: sealed('a') });`,
  ],
  '/collect': ['text/plain', 'stored'],
};
const type = (text) =>
  `(() => { const i = document.querySelector('#palette input'); i.value = '${text}'; i.oninput(); })()`;
const key = (name, more = '') =>
  `(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true, cancelable: true${more} }))`;
const FOUND = "document.querySelector('.found').innerText";

test(
  'a name leads to a view, a request or a function, and back to where one was',
  { skip, timeout: 90000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t, { args: ['--window-size=1300,900'] });
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Network');
    await until(
      'the request',
      () => c1("document.getElementById('view').innerText"),
      (s) => s?.includes('collect'),
    );

    await c1(key('k', ', ctrlKey: true'));
    assert.match(await c1(FOUND), /Views[\s\S]*Network[\s\S]*Actions/, 'without a word it lists where one can go');
    await c1(type('collect post'));
    await until(
      'the request',
      () => c1(FOUND),
      (s) => /request[\s\S]*POST \/collect/i.test(s),
    );
    await c1(key('Enter'));
    await until(
      'its detail',
      () => c1("document.querySelector('.request-head .address')?.textContent"),
      (s) => /collect/.test(s),
    );
    assert.equal(await c1("document.getElementById('palette').open"), false);

    await c1(key('k', ', ctrlKey: true'));
    await c1(type('sealed'));
    await until(
      'the function',
      () => c1(FOUND),
      (s) => /function[\s\S]*sealed\s+pack\.js/i.test(s),
    );
    await c1(key('Enter'));
    const code = "location.hash + document.querySelector('.code-tab')?.innerText";
    await until(
      'its code',
      () => c1(code),
      (s) => /#Code[\s\S]*sealed/.test(s),
    );

    await until(
      'a way back',
      () => c1("document.getElementById('turn-back').disabled"),
      (is) => is === false,
    );
    await c1("document.getElementById('turn-back').click()");
    assert.equal(await c1('location.hash'), '#Network');
    assert.match(await c1("document.querySelector('.request-head .address').textContent"), /collect/);
    await c1("document.getElementById('turn-back').click()");
    assert.equal(await c1("document.getElementById('detail').hidden"), true, 'the list before the request was open');
    await c1("document.getElementById('turn-on').click(); document.getElementById('turn-on').click()");
    await until(
      'the code again',
      () => c1(code),
      (s) => /#Code[\s\S]*sealed/.test(s),
    );
    assert.equal(await c1("document.getElementById('turn-on').disabled"), true);

    await c1(key('k', ', ctrlKey: true'));
    assert.match(await c1(FOUND), /Last places[\s\S]*POST/);
    await c1(type('no such name'));
    await until(
      'nothing',
      () => c1(FOUND),
      (s) => /Nothing on 127\.0\.0\.1:\d+ has this in its name/.test(s),
    );
  },
);
