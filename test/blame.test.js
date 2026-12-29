// "Is it the site or is it us?": first how runs are compared, then with both real browsers, one after the other.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { blame, compareRuns, programs } from '../src/blame.js';
import { render } from '../src/untrusted.js';
import { visit } from '../src/visit.js';
import { CANARY, outside, unknownFields } from './hostile.js';

const run = (more) => ({
  browser: 'Chrome/1',
  recorded: true,
  finished: true,
  title: 'shop',
  text: ['hello'],
  errors: [],
  failed: [],
  died: [],
  requests: 3,
  load_ms: 200,
  page_height: 900,
  page_width: 1280,
  window_width: 1280,
  ...more,
});
const HOME = 'https://shop.example/';
const error = (text) => ({ errors: [{ text, url: 'https://shop.example/a.js?v=1' }] });
const list = (rows) => (rows?.items ?? []).map((r) => [r.what, r.in_plain, r.in_c1]);

test('only what every run of one browser has and no run of the other counts as ours', () => {
  const always = compareRuns(HOME, [run(), run()], [run(error('x is null')), run(error('x is null'))]);
  assert.deepEqual(list(always.differences), [['error', '0 of 2', '2 of 2']]);
  assert.match(always.answer, /points to C1/);
  const once = compareRuns(HOME, [run(), run()], [run(error('x is null')), run()]);
  assert.equal(once.differences.total, 0);
  assert.deepEqual(list(once.changes_by_itself), [['error', '0 of 2', '1 of 2']]);
  const site = compareRuns(
    HOME,
    [run(error('id 12345')), run(error('id 777'))],
    [run(error('id 1')), run(error('id 999'))],
  );
  assert.equal(site.differences.total, 0, 'numbers made up for each visit do not matter');
  const both = compareRuns(HOME, [run(error('a')), run(error('a'))], [run(error('a')), run(error('a'))]);
  assert.match(both.answer, /come from the site/);
  assert.equal(compareRuns(HOME, [run(), run()], [run(), run()]).answer, 'Nothing differed.');
});

// A number that a site makes up for each visit changes between two runs of one browser. These do not.
for (const [name, plain, c1] of [
  ['another status in the text', { text: ['Status: 200'] }, { text: ['Status: 403'] }],
  ['another number in the title', { title: 'Error 200' }, { title: 'Error 503' }],
  ['another digest', { text: ['canvas 3fa9c1d27788'] }, { text: ['canvas 99bbc1d20011'] }],
  [
    'another word behind 300 letters',
    { text: [`${'a word '.repeat(60)}yes`] },
    { text: [`${'a word '.repeat(60)}no`] },
  ],
])
  test(`what differs in every run is told: ${name}`, () => {
    assert.notEqual(compareRuns(HOME, [run(plain), run(plain)], [run(c1), run(c1)]).answer, 'Nothing differed.');
  });

test('both sides of such a difference are shown, and numbers that change are called that', () => {
  const both = (a, b) =>
    compareRuns(
      HOME,
      a.map((text) => run({ text: [text] })),
      b.map((text) => run({ text: [text] })),
    );
  const texts = (found) => found.differences.items.map((r) => [r.in_plain, r.in_c1, render(r, false).data.text]);
  const status = both(['Status: 200', 'Status: 200'], ['Status: 403', 'Status: 403']);
  assert.deepEqual(texts(status), [
    ['2 of 2', '0 of 2', 'Status: 200'],
    ['0 of 2', '2 of 2', 'Status: 403'],
  ]);
  const long = 'a word '.repeat(60);
  for (const [, , text] of texts(both([`${long}200`, `${long}200`], [`${long}403`, `${long}403`])))
    assert.match(text, /^….*(200|403)$/);
  const changing = both(['id 111', 'id 222'], ['id 333', 'id 444']);
  assert.equal(changing.differences.total, 0);
  assert.match(changing.answer, /also change between two runs/);
  assert.match(both(['id 111'], ['id 333']).answer, /One run cannot say/);
});

test('a page that dies is said in one line, and a crash that came once is not blamed on anybody', () => {
  const dead = run({ died: ['the page'], text: undefined, title: undefined, finished: false });
  const always = compareRuns(HOME, [run({ text: ['a', 'b'] }), run({ text: ['a', 'b'] })], [dead, dead]);
  assert.deepEqual(list(always.differences), [['died', '0 of 2', '2 of 2']]);
  assert.match(compareRuns(HOME, [run(), run()], [run(), dead]).answer, /not enough to say whose fault/);
  assert.match(compareRuns(HOME, [dead, dead], [dead, dead]).answer, /Plain Brave fails in the same way/);
});

test('numbers differ only when they are further apart than two runs of one browser', () => {
  const height = (...all) => all.map((page_height) => run({ page_height }));
  const differs = (a, b) => compareRuns(HOME, a, b).measured.find((m) => m.what === 'page_height').differs;
  assert.equal(differs(height(900, 910), height(2000, 2010)), true);
  assert.equal(differs(height(900, 1900), height(2000, 2900)), false);
  const slow = compareRuns(HOME, [run(), run()], [run({ load_ms: 2000 }), run({ load_ms: 2100 })]);
  assert.match(slow.answer, /Only the time to load/);
});

test('words of the page stay inside their marks', () => {
  const words = {
    ...error(CANARY),
    title: CANARY,
    text: [CANARY],
    failed: [{ url: `https://x/${CANARY}`, method: 'GET', why: 'net::ERR_FAILED' }],
  };
  for (const [a, b] of [
    [run(words), run()],
    [run(), run(words)],
    [run(words), run(words)],
  ]) {
    const answer = render(compareRuns(`https://x/${CANARY}`, [a, a], [b, b]), true);
    assert.ok(JSON.stringify(answer).includes(CANARY));
    assert.deepEqual(
      outside(answer).filter((s) => s.includes(CANARY)),
      [],
    );
    assert.deepEqual(unknownFields(answer), []);
  }
});

test('a test never takes the copy a person works with', (t) => {
  const before = process.env.C1_BROWSER;
  t.after(() => {
    if (before === undefined) delete process.env.C1_BROWSER;
    else process.env.C1_BROWSER = before;
  });
  delete process.env.C1_BROWSER;
  try {
    assert.match(programs().c1, /Component/);
  } catch (e) {
    assert.match(e.message, /not found/); // Here is no browser at all
  }
});

const skip = (() => {
  try {
    return fs.existsSync(programs().c1) ? false : 'needs our own browser build';
  } catch (e) {
    return e.message;
  }
})();

async function serve(t, page) {
  let visits = 0;
  const site = http.createServer((q, r) => {
    r.setHeader('content-type', 'text/html');
    if (q.url === '/missing') r.statusCode = 404;
    r.end(q.url === '/' ? page(++visits) : 'ok');
  });
  await new Promise((ok) => {
    site.listen(0, '127.0.0.1', ok);
  });
  t.after(() => {
    site.close();
    site.closeAllConnections();
  });
  return `http://127.0.0.1:${site.address().port}/`;
}
const ICON = '<!doctype html><link rel=icon href="data:,"><title>t</title>';

test(
  'both browsers in turn: what is ours, what is the site, and what changes by itself',
  { skip, timeout: 120000 },
  async (t) => {
    // Every second visit is one of C1, so the site can act as if it were a fault of ours.
    const home = await serve(
      t,
      (n) => `${ICON}<p>always here<p>visit number ${'abcdefgh'[n]}<script>
      fetch('/missing'); console.error('of the site');
      ${n % 2 ? '' : "document.body.append('only here'); null.broken"}</script>`,
    );
    const found = await blame(home, { headless: true, seconds: 1 });
    const texts = (rows) =>
      rows.items.map((r) => `${r.what}: ${JSON.stringify(r.data.fields?.text ?? r.data.text)}`).join('\n');
    t.diagnostic(JSON.stringify(found.measured));
    assert.match(found.answer, /points to C1/);
    const plain = render(found, false);
    assert.match(texts(plain.differences), /only here/);
    assert.match(texts(plain.differences), /error: .*null/);
    assert.equal(plain.differences.total, 2, texts(plain.differences));
    assert.match(texts(plain.both), /of the site/);
    assert.match(texts(plain.both), /missing/);
    assert.equal(plain.changes_by_itself.total, 4, texts(plain.changes_by_itself));
    assert.equal(plain.missing, undefined, 'C1 recorded');
  },
);

test('a page that dies and a page that hangs are noticed', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, () => `${ICON}<p>text`);
  const { c1: program } = programs();
  const during = (cdp, session) => {
    cdp.send('Page.crash', {}, session).catch(() => {});
  };
  const dead = await visit(home, { program, headless: true, seconds: 3, during });
  assert.deepEqual([dead.died, dead.text], [['the page'], undefined]);
  const busy = await serve(
    t,
    () => `${ICON}<p>text<script>onload = () => setTimeout(() => { for (;;); }, 100)</script>`,
  );
  const stuck = await visit(busy, { program, headless: true, seconds: 1 });
  assert.equal(stuck.stuck, true);
});
