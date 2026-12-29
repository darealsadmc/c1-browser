// What a script did, as a tree, a graph and by stack, and the exact rows of two stretches of time. In our own browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const BODY = 'cores and width';
const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/a.js"></script>'],
  '/a.js': [
    'text/javascript',
    `function cores(){return navigator.hardwareConcurrency}
function width(){return screen.width}
function gather(){cores();for(let i=0;i<5;i++)width();}
function post(){fetch('/in',{method:'POST',body:'${BODY}'})}
function main(){gather();post()}
main();
setTimeout(function later(){cores()},300);`,
  ],
  '/in': ['text/plain', 'ok'],
};
const press = (text) =>
  `[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(${JSON.stringify(text)})).click()`;
const rows = `[...document.querySelectorAll('#view .row')].map((r) => [r.dataset.type, r.innerText.replaceAll('\\n', ' ')])`;
const named = (list, type) => list.filter(([t]) => t === type).map(([, text]) => text);

async function open(t) {
  const home = await serve(t, SITE);
  const browser = await start(t);
  await browser.open(`${home}/`);
  return browser.open('chrome://c1/#Execution');
}

test('the tree numbers what a script did inside the functions that did it', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t);
  const all = await until('both tasks', () => c1(rows), (r) => Array.isArray(r) && named(r, 'task').length === 2 && named(r, 'step').length > 5); // prettier-ignore
  const functions = named(all, 'function').map((f) => /(cores|width|gather|post|main|later)\b/.exec(f)?.[0]).filter(Boolean); // prettier-ignore
  assert.deepEqual(functions, ['main', 'gather', 'cores', 'width', 'post', 'later', 'cores']);
  // Five equal reads are written the 1st, the 2nd and the 4th time.
  const steps = named(all, 'step')
    .map((s) => /hardwareConcurrency|Screen\.width|\/in/.exec(s)?.[0])
    .filter(Boolean);
  const width = 'Screen.width';
  assert.deepEqual(steps, ['hardwareConcurrency', width, width, width, '/in', 'hardwareConcurrency']);

  // A closed function hides what is in it and nothing else.
  await c1(`[...document.querySelectorAll('.row[data-type=function]')].find((r) => /gather/.test(r.innerText)).querySelector('.turn').click()`); // prettier-ignore
  const less = await until(
    'it to close',
    () => c1(rows),
    (r) => r.length < all.length,
  );
  assert.ok(!named(less, 'function').some((f) => /width/.test(f)) && named(less, 'function').some((f) => /post/.test(f))); // prettier-ignore
});

test(
  'stacks lead to the digest of what was sent, and the graph draws the functions',
  { skip, timeout: 60000 },
  async (t) => {
    const c1 = await open(t);
    await until(
      'the tree',
      () => c1(rows),
      (r) => Array.isArray(r) && named(r, 'step').length > 5,
    );
    await c1(press('Stacks'));
    const digest = createHash('sha256').update(BODY).digest('hex');
    await until('the stack that sent', () => c1(rows), (r) => r.some(([, s]) => /^post ← main/.test(s) && s.includes(digest.slice(0, 8)))); // prettier-ignore
    await c1(`[...document.querySelectorAll('.row')].find((r) => /^post ← main/.test(r.innerText)).click()`);
    await until(
      'the whole digest',
      () => c1(`document.getElementById('detail').innerText`),
      (s) => s.includes(digest),
    );

    await c1(press('Graph'));
    const drawn = await until('the graph', () => c1(`document.querySelector('.graph-box').textContent`), (s) => /gather/.test(s)); // prettier-ignore
    for (const name of ['main', 'cores', 'width', 'post', 'later']) assert.ok(drawn.includes(name), name);
  },
);

test('what a view shows is copied as exact rows', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t);
  await until(
    'the tree',
    () => c1(rows),
    (r) => Array.isArray(r) && named(r, 'step').length > 5,
  );
  await c1(`navigator.clipboard.writeText = async (text) => { window.copied = text; }`);
  await c1(press('API'));
  await until(
    'the table',
    () => c1(rows),
    (r) => r.some(([, s]) => /Screen\.width/.test(s)),
  );
  await c1(press('Columns'));
  await c1(press('Copy JSONL'));
  const text = await until(
    'the rows',
    () => c1('window.copied'),
    (s) => typeof s === 'string',
  );
  const [head, ...list] = text.trimEnd().split('\n').map((l) => JSON.parse(l)); // prettier-ignore
  assert.deepEqual([head.c1, head.view, head.rows], ['slice', 'apis', list.length]);
  const width = list.find((r) => r.api === 'Screen.width');
  // The fifth call has no record of its own, but the number of all calls comes a second later.
  assert.deepEqual([width.calls, width.calls_are, width.calls_with_caller, width.values], [5, 'exact', 5, 1]);
  assert.match(head.units.calls, /^calls_are says how good/);
});
