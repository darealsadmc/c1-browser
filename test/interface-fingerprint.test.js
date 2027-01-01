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
      // The protection of Brave changes single numbers of a picture by one, in every session others.
      (s) => s && s.split(',').every((n, k) => Math.abs(n - [204, 0, 51, 255][k]) <= 1),
    );

    const press = (name) => `[...document.querySelectorAll('#view .chips button')].find((b) => b.textContent.startsWith('${name}')).click()`; // prettier-ignore
    await c1(press('Browser and device'));
    await until(
      'one surface',
      view,
      (s) => /Navigator\.userAgent/.test(s) && !/toDataURL/.test(s) && !/120 × 40/.test(s),
    );
  },
);

test('answers that cannot both be true stand above, and lead to their events', { skip, timeout: 60000 }, async (t) => {
  const home = await serve(t, {
    '/': ['text/html', '<title>Two languages</title><script src="/two.js"></script>'],
    // A page can choose this header.
    '/two.js': [
      'text/javascript',
      "document.title = navigator.language; fetch('/x', { headers: { 'accept-language': 'xh-ZA' } });",
    ],
    '/x': ['text/plain', 'ok'],
  });
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  await browser.open(`${home}/`);
  const c1 = await browser.open('chrome://c1/#Fingerprint');
  const list = () => c1("document.querySelector('.contradictions')?.innerText ?? ''");
  const text = await until('the contradiction', list, (s) => /language/.test(s) && /xh-ZA/.test(s));
  assert.match(text, /Navigator\.language/);
  assert.match(text, /accept-language \(request\)/);
  await c1(
    "[...document.querySelectorAll('.contradictions .side')].find((s) => s.textContent.includes('xh-ZA')).querySelector('button').click()",
  );
  await until(
    'the request',
    () => c1('document.body.innerText'),
    (s) => /xh-ZA/.test(s) && /\/x\b/.test(s),
  );
});

// Each picture has another colour, as equal ones are one card.
const drawing = (n) => `for (let k = 0; k < ${n}; k++) {
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'rgb(' + k * 40 + ', 90, 90)';
  pen.fillRect(0, 0, 300, 150);
  canvas.toDataURL();
}`;

// The colour in the middle of the place after the last card, as it was painted, and that of the view it lies in.
async function paintedAfterLast(c1) {
  const place = await c1(`(() => {
    const box = document.querySelector('.pictures').getBoundingClientRect();
    const last = document.querySelector('.picture-card:last-of-type').getBoundingClientRect();
    return { x: (last.right + box.right) / 2, y: (last.top + last.bottom) / 2, isFree: box.right - last.right > 40 };
  })()`);
  if (!place.isFree) return null;
  const { data } = await c1.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: place.x, y: place.y, width: 1, height: 1, scale: 1 },
  });
  return c1(`(async () => {
    const bytes = Uint8Array.from(atob('${data}'), (c) => c.charCodeAt(0));
    const pen = new OffscreenCanvas(1, 1).getContext('2d');
    pen.drawImage(await createImageBitmap(new Blob([bytes], { type: 'image/png' })), 0, 0);
    const [r, g, b] = pen.getImageData(0, 0, 1, 1).data;
    let view = document.querySelector('.pictures').parentElement;
    const colour = () => getComputedStyle(view).backgroundColor;
    while (colour() === 'rgba(0, 0, 0, 0)') view = view.parentElement;
    return { painted: 'rgb(' + [r, g, b].join(', ') + ')', view: colour(), is: view.className || view.id };
  })()`);
}

for (const [n, scheme] of [1, 2, 5].flatMap((n) => [
  [n, 'light'],
  [n, 'dark'],
]))
  test(`a place without a card looks like the view: ${n} in ${scheme}`, { skip, timeout: 60000 }, async (t) => {
    const home = await serve(t, {
      '/': ['text/html', '<title>Pictures</title><script src="/draw.js"></script>'],
      '/draw.js': ['text/javascript', drawing(n)],
    });
    const browser = await start(t, { args: ['--window-size=1700,900'] });
    await browser.open(`${home}/`);
    const c1 = await browser.open('chrome://c1/#Fingerprint');
    await c1.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await until('the cards', () => c1("document.querySelectorAll('.picture-card').length"), (all) => all === n); // prettier-ignore
    const found = await paintedAfterLast(c1);
    assert.ok(found, 'at this width the last row has room');
    assert.equal(found.painted, found.view, `beside the cards, in ${found.is}`);
  });
