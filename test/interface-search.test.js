// The Search view of the C1 page, in our browser.
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

test('the Search view finds a reading and its code, and opens both', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, {
    '/': ['text/html', '<!doctype html><title>t</title><link rel=icon href="data:,"><script src="/a.js"></script>'],
    '/a.js': ['text/javascript', 'function look(){return screen.colorDepth}\nlook();'],
  });
  const browser = await start(t);
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Search');
  const view = () => c1(`document.getElementById('view').innerText`);
  await until('the field', () => c1(`!!document.getElementById('everywhere')`), Boolean);
  await c1(`(() => {
    const field = document.getElementById('everywhere');
    field.value = 'colorDepth';
    field.dispatchEvent(new Event('input'));
  })()`);
  await until('both', view, (s) => /source/.test(s) && /Screen\.colorDepth/.test(s));
  await c1(`document.querySelector('#view .row[data-code]').click()`);
  const line = `document.querySelector('.code-pane .line[aria-selected=true]')?.textContent`;
  await until('the code', () => c1(line), (s) => /screen\.colorDepth/.test(s)); // prettier-ignore
  await c1(
    `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', ctrlKey: true, shiftKey: true, bubbles: true }))`,
  );
  await until('the way back', view, (s) => /source/.test(s));
  await c1(`document.querySelector('#view .row[data-kind=take]').click()`);
  await until('the event', () => c1(`document.getElementById('detail').innerText`), (s) => /Screen\.colorDepth/.test(s)); // prettier-ignore
});
