// Files shown as what they are: in the body of a request, in its row, and in a call of a canvas.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { MP3, OPUS, png, wav, WOFF, WOFF2 } from './files.js';
import { openRecording, the } from './hands.js';
import { Site } from './shop.js';
import { randomModule } from './wasm-build.js';

const HOME = 'https://shop.example/';
const RED = [200, 40, 40];
const GREEN = [30, 160, 60];
const FILES = [
  ['red.png', 'image/png', png(64, 32, RED)],
  ['wrong.jpg', 'image/jpeg', Buffer.concat([png(20, 20, GREEN), Buffer.from('hidden')])],
  ['code.js', 'text/javascript', png(8, 8, GREEN)],
  ['none.png', 'image/png', Buffer.from('{"not":"a picture"}')],
  ['huge.png', 'image/png', png(1, 1, RED, [60000, 60000])],
  ['font.woff2', 'font/woff2', WOFF2],
  ['boxes.woff', 'font/woff', WOFF],
  ['tone.wav', 'audio/wav', wav(Array.from({ length: 4000 }, (_, n) => Math.round(Math.sin(n / 9) * 20000)))],
  ['tone.mp3', 'audio/mpeg', MP3],
  ['tone.ogg', 'audio/ogg', OPUS],
  ['module.wasm', 'application/wasm', randomModule(7)],
  ['page.css', 'text/css', Buffer.from('a:hover{color:red;margin:0 1px}b{top:0}')],
  ['some.pdf', 'application/octet-stream', Buffer.from('%PDF-1.7\n\x00\xff\x01', 'latin1')],
];

function recording(more = 0) {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function draw(){ return canvas.toDataURL() }');
  site.read(at(1), 'HTMLCanvasElement', 'toDataURL', `data:image/png;base64,${png(12, 6, GREEN).toString('base64')}`);
  const load = (name, type, answer) =>
    site.request(at(1), `${HOME}${name}`, { answer, got: `content-type: ${type}\n` });
  for (const file of FILES) load(...file);
  for (let n = 0; n < more; n++) load(`n${n}.png`, 'image/png', png(16, 16, n % 2 ? RED : GREEN));
  return site.end();
}

const GOT = '.halves > .tabbed:has([aria-label="Response"]) [role="tabpanel"]:not([hidden])';
const colourOf = (canvas) =>
  `(() => { const c = ${canvas}; return c && [c.width, c.height, ...c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data.slice(0, 3)]; })()`;
const isNear = (a, b) => a?.length === b.length && a.every((n, k) => Math.abs(n - b[k]) < 4);

test('a body is shown as the file it is', { skip, timeout: 120000 }, async (t) => {
  const { c1, click } = await openRecording(t, recording(), 'Network');
  const shown = (selector) => c1(`${the(selector)}?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
  const shows = (selector, pattern) => until(`${selector} ${pattern}`, () => shown(selector), (s) => pattern.test(s)); // prettier-ignore
  const open = async (name) => {
    await click(the('#view .row', name));
    await shows('.request-head .address', new RegExp(`${name}$`));
  };
  const facts = (pattern) => shows(`${GOT} .body-facts`, pattern);
  const foot = (pattern) => shows(`${GOT} .body-foot`, pattern);

  await open('red.png');
  await facts(/^image\/png PNG 64 × 32 SHA-256/);
  await until('red', () => c1(colourOf(the(`${GOT} .picture`))), (c) => isNear(c, [64, 32, ...RED])); // prettier-ignore
  assert.equal(await c1(`document.querySelectorAll('${GOT} .body-facts .bad').length`), 0);

  // What the bytes say and the server does not, and what stands behind the end.
  await open('wrong.jpg');
  await facts(/^image\/jpeg ≠ PNG 20 × 20 \+6 B SHA-256/);
  await until('green', () => c1(colourOf(the(`${GOT} .picture`))), (c) => isNear(c, [20, 20, ...GREEN])); // prettier-ignore
  await open('code.js');
  await facts(/^text\/javascript ≠ PNG 8 × 8 SHA/);
  await open('none.png');
  await facts(/^image\/png ≠ text SHA/);
  await shows(`${GOT} .lines`, /"not"/);
  await open('huge.png');
  await foot(/^60000 × 60000 is too large to draw/);

  await open('font.woff2');
  await foot(/^(Boxes 6 glyphs )?5 characters 340 B/); // Its tables, or measured where a page cannot unpack them
  assert.equal(await shown(`${GOT} .letters`), 'AB a 1 \ue001');
  await open('boxes.woff');
  await foot(/^Boxes 6 glyphs 5 characters/);
  assert.equal(await shown(`${GOT} .letters`), 'AB a 1 \ue001');
  assert.equal(await c1(`document.fonts.check('26px ' + ${the(`${GOT} .letters`)}.style.fontFamily, 'A')`), true);

  for (const [name, said] of [
    ['tone.wav', /^0\.50 s 8,000 Hz 1 ch 16 bit/],
    ['tone.mp3', /^0\.50 s 16,000 Hz 1 ch/],
    ['tone.ogg', /^0\.41 s 48,000 Hz 1 ch/],
  ]) {
    await open(name);
    await foot(said);
    const points = () => c1(`${the(`${GOT} .wave path`)}?.getAttribute('d').split('L').length ?? 0`);
    await until(`the wave of ${name}`, points, (n) => n === 1200);
    const heights = await c1(`${the(`${GOT} .wave path`)}.getBBox().height`);
    assert.ok(heights > 0.1 && heights <= 2, `${name} ${heights}`);
  }

  await open('module.wasm');
  await shows(`${GOT} .sections`, /^Section Offset Size Holds type 0x8 .*code 0x/);
  await open('page.css');
  await shows(`${GOT} .lines`, /a:hover \{.*color: red;.*margin: 0 1px/);
  await open('some.pdf');
  await facts(/^application\/octet-stream PDF SHA/);
  await shows(`${GOT} .dump`, /^00000000 25 50 44 46/);

  // The picture that a canvas gave.
  await c1(`location.hash = 'Trace'; document.querySelector('#tabs button[data-tab="Trace"]')?.click()`);
  await click(the('#tabs button', 'Trace'));
  await click(the('#view .row', 'toDataURL'));
  await shows('.held-file .body-facts', /^image\/png PNG 12 × 6 SHA-256/);
  await until('its picture', () => c1(colourOf(the('.held-file .picture'))), (c) => isNear(c, [12, 6, ...GREEN])); // prettier-ignore
});

test('a picture stands small in the row of its request', { skip, timeout: 120000 }, async (t) => {
  const { c1, click, key } = await openRecording(t, recording(300), 'Network');
  const row = (name) => `[...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${name}'))`;
  const small = (name) => c1(colourOf(`${row(name)}?.querySelector('.small canvas')`));
  const told = (name) => c1(`${row(name)}?.querySelector('.small b')?.innerText`);
  const isDrawn = (name, colour) => until(`the picture of ${name}`, () => small(name), (c) => isNear(c, colour)); // prettier-ignore
  await isDrawn('red.png', [32, 16, ...RED]);
  await isDrawn('wrong.jpg', [20, 20, ...GREEN]);
  await until('the false type', () => told('code.js'), (s) => s === '≠ PNG'); // prettier-ignore
  await until('no picture', () => told('none.png'), (s) => s === '≠ text'); // prettier-ignore
  assert.equal(await told('red.png'), undefined);
  assert.equal(await small('huge.png'), null);

  // Rows far down draw theirs when they come into sight, also when the view is paused and one row was pressed before.
  await click(the('#pause'));
  await click(the('#view .row', 'red.png'));
  await until('the row is chosen', () => c1(`${row('red.png')}.getAttribute('aria-selected')`), (is) => is === 'true'); // prettier-ignore
  await key('Escape');
  await c1(`document.querySelector('#view').scrollTop = 1e6`);
  await isDrawn('n299.png', [16, 16, ...RED]);
  await isDrawn('n298.png', [16, 16, ...GREEN]);
  await c1(`document.querySelector('#view').scrollTop = 0`);
  await isDrawn('red.png', [32, 16, ...RED]);
});
