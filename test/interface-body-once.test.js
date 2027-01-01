// A body is laid out once, for the width it has in the page. Otherwise its lines jump at every step through a list.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const WORDS = Array.from({ length: 30 }, (_, n) => `word${n}`);
const SITE = {
  '/': ['text/html', '<title>Once</title><canvas></canvas><script src="/a.js"></script>'],
  '/a.js': [
    'text/javascript',
    `document.querySelector('canvas').getContext('2d').fillRect(0, 0, 9, 9);
document.querySelector('canvas').toDataURL();
fetch('/one'); fetch('/two');`,
  ],
  '/one': ['application/json', JSON.stringify({ first: 1, text: WORDS.join(' '), list: WORDS })],
  '/two': ['application/json', JSON.stringify({ second: 2, text: WORDS.join(' '), list: WORDS })],
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const RESPONSE = `[...document.querySelectorAll('.halves > .tabbed')][1]`;
const open = (path) =>
  `[...document.querySelectorAll('#view .row[data-id]')].find((r) => r.innerText.includes('${path}')).click()`;
const tab = (title) => `[...${RESPONSE}.querySelectorAll('[role="tab"]')].find((b) => b.textContent.startsWith('${title}')).click()`; // prettier-ignore
const shown = `${RESPONSE}?.querySelector('.body-box')?.innerText ?? ''`;

test(
  'a body is drawn once when a request is opened, and not before its tab is',
  { skip, timeout: 90000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t, { args: ['--window-size=1400,900'] });
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Network');
    const rows = () => c1(`document.getElementById('view').innerText`);
    await until('the requests', rows, (s) => s.includes('/one') && s.includes('/two')); // prettier-ignore
    // What is put into a box for a body, with the half of the request it is in and how many lines it has.
    await c1(`globalThis.drawn = [];
    new MutationObserver((all) => {
      for (const { target, addedNodes } of all) {
        if (!target.matches?.('.body-box') || !addedNodes.length) continue;
        const half = [...document.querySelectorAll('.halves > .tabbed')].findIndex((h) => h.contains(target));
        const lines = target.querySelector('.code-scroll')?.style.getPropertyValue('--lines');
        drawn.push({ half, lines });
      }
    }).observe(document, { childList: true, subtree: true }); 1`);
    const ofResponse = async () => (await c1('drawn')).filter((d) => d.half === 1).map((d) => d.lines);
    for (const [path, word] of [
      ['/one', /"first"/],
      ['/two', /"second"/],
      ['/one', /"first"/],
    ]) {
      await c1('drawn.length = 0');
      await c1(open(path));
      await until(path, () => c1(shown), (s) => word.test(s)); // prettier-ignore
      await wait(400); // What would come after it
      const all = await ofResponse();
      assert.equal(all.length, 1, `${path} was drawn ${all.length} times, with ${all.join(' and ')} lines`);
    }

    // Behind another tab it has no width, and waits.
    await c1(tab('Headers'));
    await c1('drawn.length = 0');
    await c1(open('/two'));
    await wait(600);
    assert.deepEqual(await ofResponse(), []);
    await c1(tab('Body'));
    await until('the body', () => c1(shown), (s) => /"second"/.test(s)); // prettier-ignore
    await wait(400);
    assert.equal((await ofResponse()).length, 1);

    // Another form and another width are read again.
    await c1(`(() => { const s = ${RESPONSE}.querySelector('.body-bar select'); s.value = 'Text'; s.onchange(); })()`);
    await until('the text', () => c1(shown), (s) => /\{"second":2/.test(s)); // prettier-ignore

    // The picture a call gave, which stands in the detail of the call.
    await c1('drawn.length = 0');
    await c1(`[...document.querySelectorAll('#tabs button')].find((b) => b.textContent.trim() === 'Trace').click()`);
    const call = `[...document.querySelectorAll('#view .row[data-id]')].find((r) => r.innerText.includes('toDataURL'))`;
    await until('the call', () => c1(`!!${call}`), Boolean);
    await c1(`${call}.click()`);
    await until('the picture', () => c1(`!!document.querySelector('#detail .body-box img, #detail .body-box canvas')`), Boolean); // prettier-ignore
    await wait(400);
    assert.equal((await c1('drawn')).length, 1);
  },
);
