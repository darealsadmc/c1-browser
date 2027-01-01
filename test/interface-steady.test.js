// The C1 page while a site is busy: nothing jumps, a click arrives, and an empty browser shows no zeros.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/busy.js"></script>'],
  '/busy.js': [
    'text/javascript',
    `
function tick(){navigator.language;navigator.hardwareConcurrency;for(let i=0;i<3;i++)screen.width}
function ask(){fetch('/more')}
setInterval(tick,50);setInterval(ask,400);`,
  ],
  '/more': ['text/plain', 'ok'],
};
const textOf = (id) => `document.getElementById('${id}').innerText`;

test('a browser without a site says so instead of showing zeros', { skip, timeout: 60000 }, async (t) => {
  const browser = await start(t);
  const c1 = await browser.open('chrome://c1/#Overview');
  const text = await until(
    'the first view',
    () => c1(textOf('view')),
    (s) => s && !/Loading recording/.test(s),
  );
  assert.match(text, /Open a site/);
  assert.equal(await c1("document.querySelectorAll('.strip').length"), 0);
});

test('rows stay the same elements while a site goes on', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Network');
  await until(
    'some requests',
    () => c1("document.querySelectorAll('.row[data-id]').length"),
    (n) => n > 3,
  );
  await c1(
    "window.row = document.querySelector('.row[data-id]'); window.drawn = document.querySelectorAll('.row[data-id]').length",
  );
  await until(
    'more requests',
    () => c1("document.querySelectorAll('.row[data-id]').length - window.drawn"),
    (n) => n > 2,
  );
  assert.equal(await c1("window.row === document.querySelector('.row[data-id]')"), true);

  // Between pressing and letting go nothing may move, or the click goes to another row.
  await c1(
    "window.row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); window.drawn = document.querySelectorAll('.row[data-id]').length",
  );
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await c1("document.querySelectorAll('.row[data-id]').length - window.drawn"), 0);
  await c1("window.dispatchEvent(new PointerEvent('pointerup'))");
  await until(
    'the list to go on',
    () => c1("document.querySelectorAll('.row[data-id]').length - window.drawn"),
    (n) => n > 0,
  );
});

test(
  'a script opens with what it did and its code, and a host opens its requests',
  { skip, timeout: 60000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t);
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Scripts');
    await until(
      'the script',
      () => c1('!!document.querySelector(\'.row[data-url$="busy.js"]\')'),
      (x) => x,
    );
    await c1('document.querySelector(\'.row[data-url$="busy.js"]\').click()');
    const detail = await until(
      'its code',
      () => c1(textOf('detail')),
      (s) => /function tick/.test(s),
    );
    assert.match(detail, /Navigator\.language/);

    await c1(
      "document.querySelector('#detail .back').click(); [...document.querySelectorAll('#tabs button')].find(b => b.textContent === 'Overview').click()",
    );
    await until(
      'the hosts',
      () => c1("document.querySelectorAll('.row[data-query^=Network]').length"),
      (n) => n > 0,
    );
    await c1("document.querySelector('.row[data-query^=Network]').click()");
    assert.match(
      await until(
        'the filter',
        () => c1("document.getElementById('find').value"),
        (s) => s,
      ),
      /^host:=127\.0\.0\.1/,
    );
    await until(
      'its requests',
      () => c1(textOf('view')),
      (s) => /busy\.js/.test(s),
    );
    await c1("[...document.querySelectorAll('#tabs button')].find(b => b.textContent === 'API').click()");
    assert.equal(await c1("document.getElementById('find').value"), '', 'a filter nobody typed ends with its view');
  },
);

test('the same call again and again is one row among the events', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Trace');
  await until(
    'events',
    () => c1("document.querySelectorAll('#view .row').length"),
    (n) => n > 3,
  );
  assert.equal(
    await c1("[...document.querySelectorAll('#view .row')].some(e => e.dataset.kind === 'run')"),
    false,
    'script runs are only shown when asked for',
  );
});

test('a half filled in rule survives the news of a busy site', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Breakpoints');
  await until(
    'the form',
    () => c1("!!document.querySelector('form.rule')"),
    (x) => x,
  );
  await c1("document.querySelector('[name=on]').value = 'send'; document.querySelector('[name=what]').value = 'canv'");
  const read = () => c1("document.getElementById('state').textContent");
  const before = await read();
  await until('more to be recorded', read, (s) => s !== before);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(
    await c1("document.querySelector('[name=on]').value + document.querySelector('[name=what]').value"),
    'sendcanv',
  );
});

test(
  'a recording file opens in the same views, and the live session comes back',
  { skip, timeout: 60000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t);
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Recordings');
    assert.match(
      await until(
        'the page for files',
        () => c1(textOf('view')),
        (s) => /Choose files/.test(s),
      ),
      /Kept recordings/,
    );
    // What the file dialog and dropping a file give the page.
    const file = fs.readFileSync(new URL('data/full.c1rec', import.meta.url)).toString('base64');
    await c1(
      `window.c1.read([new File([Uint8Array.from(atob('${file}'), c => c.charCodeAt(0))], 'full.c1rec')]); location.hash = ''; 1`,
    );
    await c1("[...document.querySelectorAll('#tabs button')].find(b => b.textContent === 'Trace').click()");
    const events = await until(
      'what the file holds',
      () => c1(textOf('view')),
      (s) => /cookie\s+k/.test(s),
    );
    assert.doesNotMatch(events, /127\.0\.0\.1/, 'nothing of the live session is mixed in');
    assert.match(await c1("document.getElementById('back').textContent"), /full\.c1rec/);
    await c1("document.getElementById('back').click()");
    await until(
      'the live session',
      () => c1(textOf('view')),
      (s) => /hardwareConcurrency|language/.test(s),
    );

    await c1("window.c1.read([new File(['no recording at all'], 'x.c1rec')]); 1");
    await until(
      'a clear answer to a wrong file',
      () => c1(textOf('state')),
      (s) => /Not a C1 recording/.test(s),
    );
  },
);
