// Moving through a recording on the C1 page: a moment, a range, and one event after the other.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/s.js"></script>'],
  '/s.js': ['text/javascript', `
const later=(ms,f)=>setTimeout(f,ms);
navigator.language;
later(600,()=>{navigator.hardwareConcurrency});
later(1200,()=>{screen.width;fetch('/end').then(()=>document.title='done')});`],
  '/end': ['text/plain', 'ok'],
};
const textOf = id => `document.getElementById('${id}').innerText`;
const tab = name => `[...document.querySelectorAll('#tabs button')].find(b => b.textContent === '${name}').click()`;
const key = k => `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`;
// Presses the strip at a share of its width, and lets go at another.
const drag = (a, b = a) => `(() => { const c = document.getElementById('strip-chart'), r = c.getBoundingClientRect(); c.setPointerCapture = () => {};
  for (const [type, x] of [['pointerdown', ${a}], ['pointermove', ${b}], ['pointerup', ${b}]]) c.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: r.left + x * r.width, clientY: r.top + 5 })); })()`;

test('the views show the state at a chosen moment, and events can be stepped through', { skip, timeout: 60000 }, async t => {
  const home = await serve(t, SITE);
  const browser = await start(t);
  const site = await browser.open(`${home}/`);
  await until('the site to finish', () => site('document.title'), s => s === 'done');
  const c1 = await browser.open('chrome://c1/#API');
  await until('all readings', () => c1(textOf('view')), s => /Screen\.width/.test(s));
  assert.equal(await c1("document.getElementById('strip').hidden"), false);

  await c1(drag(0.75));
  const then = await until('the moment', () => c1(textOf('view')), s => !/Screen\.width/.test(s));
  assert.match(then, /hardwareConcurrency/);
  assert.match(await c1("document.getElementById('head').textContent"), /^t \d+\.\d+ ×$/);

  await c1(tab('Trace'));
  await until('what came later, paler', () => c1("document.querySelectorAll('.row[data-later]').length"), n => n > 0);
  const chosen = () => c1("document.querySelector('.row[aria-selected=true]')?.innerText.replaceAll('\\n', ' ')");
  await c1("document.getElementById('find').value = 'kind:take'; document.getElementById('find').oninput({ target: document.getElementById('find') })");
  await c1(key('.'));
  assert.match(await until('the next event', chosen, Boolean), /Screen\.width/);
  await c1(key(','));
  assert.match(await until('the one before', chosen, s => !/Screen\.width/.test(s)), /hardwareConcurrency/);
  await c1(key(','));
  assert.match(await until('the first', chosen, s => !/hardwareConcurrency/.test(s)), /language/);

  await c1("document.getElementById('head').click()");
  await until('the end again', () => c1("document.querySelectorAll('.row[data-later]').length"), n => n === 0);
  // Halfway between two readings on each side, since nobody knows how long the page took to load.
  const [first, middle, last] = await c1("[...document.querySelectorAll('#view .row')].map(r => Number(r.children[0].innerText))");
  // The strip says which second is under the pointer; at its right edge that is the end.
  await c1(`(() => { const c = document.getElementById('strip-chart'), r = c.getBoundingClientRect();
    c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.right, clientY: r.top + 5 })); })()`);
  const end = Number.parseFloat(await c1(textOf('tip')));
  await c1(drag((first + middle) / 2 / end, (middle + last) / 2 / end));
  await until('only the range', () => c1(textOf('view')), s => /hardwareConcurrency/.test(s) && !/language|Screen\.width/.test(s));
  assert.equal(await c1("document.getElementById('span').value"), 'drag');
});
