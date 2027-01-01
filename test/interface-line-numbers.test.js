// The number of a line stays at the left edge while the code is scrolled sideways, in every view of code.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const SHORT = Array.from({ length: 12 }, (_, n) => `const s${n} = ${n};`).join('\n');
const SITE = {
  '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/wide.js"></script>'],
  '/wide.js': [
    'text/javascript',
    `${SHORT}\nconst long = '${'wide '.repeat(200)}';\nfunction ask() { fetch('/asked'); navigator.language; }\nask();\n${SHORT.replaceAll('s', 'z').replaceAll('conzt', 'const')}`,
  ],
};
// Scrolls every code in sight to its right end: how far the numbers of its lines are from its left edge.
const EDGES = `(async () => {
  const codes = [...document.querySelectorAll('.code-scroll')].filter((c) => c.offsetParent && c.querySelector('.gutter'));
  const out = [];
  for (const code of codes) {
    code.scrollLeft = 1e6;
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const left = code.getBoundingClientRect().left;
    out.push({ scrolled: code.scrollLeft, away: [...code.querySelectorAll('.gutter')].map((g) => Math.round(g.getBoundingClientRect().left - left)) });
  }
  return out;
})()`;
const wide = (codes) => codes?.some((c) => c.scrolled > 1000 && c.away.length > 5);
function areAtTheEdge(codes) {
  for (const { scrolled, away } of codes.filter((c) => c.scrolled > 0))
    assert.deepEqual(
      away.filter((a) => Math.abs(a) > 1),
      [],
      `scrolled by ${scrolled}`,
    );
}

test('line numbers stay where they are', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, SITE);
  // In a low window the code lies below its edge, where only the first lines are drawn.
  const browser = await start(t, { args: ['--window-size=1280,900'] });
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Network');
  await until(
    'the request',
    () => c1("!!document.querySelector('.row[data-id]')"),
    (x) => x,
  );
  await until(
    'the row',
    () => c1("[...document.querySelectorAll('#view .row')].some((r) => /asked/.test(r.textContent))"),
    (x) => x,
  );
  await c1("[...document.querySelectorAll('#view .row')].find((r) => /asked/.test(r.textContent)).click()");
  const caller =
    "(() => { const b = [...document.querySelectorAll('#detail button')].find((x) => x.textContent.startsWith('Caller')); b?.click(); return !!b; })()";
  await until(
    'the tab Caller',
    () => c1(caller),
    (x) => x,
  );
  areAtTheEdge(await until('the code of the caller', () => c1(EDGES), wide));

  await c1("[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Scripts').click()");
  await until(
    'the script',
    () => c1('!!document.querySelector(\'.row[data-url$="wide.js"]\')'),
    (x) => x,
  );
  await c1('document.querySelector(\'.row[data-url$="wide.js"]\').click()');
  await c1("[...document.querySelectorAll('#tabs button')].find((b) => b.textContent === 'Code').click()");
  areAtTheEdge(await until('the code', () => c1(EDGES), wide));
});
