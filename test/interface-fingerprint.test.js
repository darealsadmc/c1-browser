// The Fingerprint view: what a page asked by surface, the picture a canvas gave, and the request an answer went into.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serve, skip, start, until } from './c1-page.js';

const SITE = {
  '/': ['text/html', '<title>Fingerprint test</title><script src="/fp.js"></script>'],
  '/fp.js': [
    'text/javascript',
    `const canvas = document.createElement('canvas');
canvas.width = 120; canvas.height = 40;
const pen = canvas.getContext('2d');
pen.fillStyle = '#c03'; pen.fillRect(0, 0, 120, 40);
pen.fillStyle = '#fff'; pen.fillText('Cwm fjord bank', 10, 20);
const picture = canvas.toDataURL();
fetch('/collect', { method: 'POST', body: JSON.stringify({ ua: navigator.userAgent, picture }) });`,
  ],
  '/collect': ['text/plain', 'stored'],
};

test(
  'questions stand by surface with where the answers went, and the picture is drawn',
  { skip, timeout: 60000 },
  async (t) => {
    const home = await serve(t, SITE);
    const browser = await start(t, { args: ['--window-size=1400,900'] });
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Fingerprint');
    const view = () => c1("document.getElementById('view').innerText");
    const text = await until('the picture', view, (s) => /120 × 40/.test(s) && /Navigator\.userAgent/.test(s));
    assert.match(text, /1 call before it\s+fillText "Cwm fjord bank", 10, 20/, 'the call before the picture');
    assert.match(text, /→\s*127\.0\.0\.1/, 'the request it went into');
    assert.match(text, /answers went out/);
    // The colour of the corner says that it is the picture and not an empty box.
    const corner =
      "[...document.querySelector('.picture-box canvas').getContext('2d').getImageData(1, 1, 1, 1).data].join()";
    await until(
      'the colours',
      () => c1(corner).catch(() => ''),
      (s) => s === '204,0,51,255',
    );

    const press = (name) => `[...document.querySelectorAll('.chips button')].find((b) => b.textContent.startsWith('${name}')).click()`; // prettier-ignore
    await c1(press('Browser and device'));
    await until(
      'one surface',
      view,
      (s) => /Navigator\.userAgent/.test(s) && !/toDataURL/.test(s) && !/120 × 40/.test(s),
    );
  },
);
