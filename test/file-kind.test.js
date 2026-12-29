// What a file is, from its bytes: format and size of a picture, a false Content-Type, bytes behind the end.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cssLayout } from '../src/css-layout.js';
import { textOfLine } from '../src/code-layout.js';
import { fileOf, whyNotDrawn, wordOf } from '../src/file-kind.js';
import { waveOf } from '../src/wave.js';
import { png, wav } from './files.js';

const letters = (text) => Buffer.from(text, 'latin1');
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const WEBP = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64');
const LOSSLESS = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
test('the format and the size of a picture come from its bytes', () => {
  const said = (bytes) => [fileOf(bytes).format, fileOf(bytes).width, fileOf(bytes).height];
  assert.deepEqual(said(png(640, 48)), ['PNG', 640, 48]);
  assert.deepEqual([said(GIF), said(WEBP), said(LOSSLESS)], [['GIF', 1, 1], ['WebP', 1, 1], ['WebP', 1, 1]]); // prettier-ignore
  assert.equal(whyNotDrawn(fileOf(png(640, 48))), undefined);
  assert.equal(whyNotDrawn(fileOf(png(1, 1, undefined, [60000, 60000]))), '60000 × 60000 is too large to draw');
  assert.equal(whyNotDrawn(fileOf(png(1, 1).subarray(0, 14))), 'the size of this PNG cannot be read');
});

test('the frames of a moving picture are counted', () => {
  const frame = GIF.subarray(-GIF.length + 19 + 8, -1); // With its delay, up to the end of the file
  const moving = Buffer.concat([GIF.subarray(0, -1), frame, frame, letters(';')]);
  assert.deepEqual([fileOf(GIF).frames, fileOf(moving).frames, fileOf(png(4, 4)).frames], [undefined, 3, undefined]);
  const head = png(4, 4).subarray(0, 33);
  const control = Buffer.from([0, 0, 0, 8, ...letters('acTL'), 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(fileOf(Buffer.concat([head, control, png(4, 4).subarray(33)])).frames, 5);
  const chunk = (name, size) => Buffer.from([...letters(name), size, 0, 0, 0, ...Array(size + (size % 2)).fill(0)]);
  const webp = Buffer.concat([letters('RIFF....WEBP'), chunk('VP8X', 10), chunk('ANMF', 17), chunk('ANMF', 16)]);
  assert.equal(fileOf(webp).frames, 2);
});

test('a Content-Type that says something else is told', () => {
  const says = (bytes, type) => [fileOf(bytes, type)?.says, fileOf(bytes, type)?.isOther];
  assert.deepEqual(says(png(1, 1), 'image/png'), [undefined, undefined]);
  assert.deepEqual(says(png(1, 1), 'IMAGE/JPEG; a=b'), ['IMAGE/JPEG', false]);
  assert.deepEqual(says(png(1, 1), 'text/javascript'), ['text/javascript', true]);
  assert.deepEqual(says(png(1, 1), 'application/octet-stream'), [undefined, undefined]);
  assert.deepEqual(says(letters('var a = 1;'), 'image/png'), ['image/png', true]);
  assert.equal(fileOf(letters('<svg/>'), 'image/svg+xml'), undefined);
  assert.equal(fileOf(letters('{"a":1}'), 'application/json'), undefined);
  assert.equal(fileOf(Buffer.concat([png(1, 1), letters('hidden')])).after, 6);
  assert.equal(fileOf(Buffer.concat([WEBP, letters('!')])).after, 1);
});

test('texts and other files that begin like a picture are none', () => {
  assert.equal(fileOf(letters('BMW=1&a=2')), undefined);
  assert.equal(fileOf(wav([1])).format, 'WAV');
  assert.equal(fileOf(Buffer.from('fffe41004200', 'hex')), undefined); // A text of UTF-16
  assert.deepEqual(['text/css', 'font/woff2', 'application/x-thing', undefined].map(wordOf), ['style', 'font', 'data', undefined]); // prettier-ignore
});

test('the outline of a WAV file', () => {
  const { rate, channels, bits, seconds, low, high } = waveOf(wav([0, 16384, -32768, 0]), 2);
  assert.deepEqual([rate, channels, bits, seconds], [8000, 1, 16, 0.0005]);
  assert.deepEqual([[...low], [...high]], [[0, -1], [0.5, 0]]); // prettier-ignore
  assert.equal(waveOf(wav([1]).subarray(0, 30), 2), undefined);
});

test('a stylesheet has a line for each rule and declaration', () => {
  const laid = (text) => {
    const layout = cssLayout(text);
    return Array.from({ length: layout.pretty.size }, (_, n) => ' '.repeat(layout.pretty.indent[n]) + textOfLine(text, layout, n).trim()); // prettier-ignore
  };
  const text = '@media (min-width:10px){a:hover,b>c{color:red;background:url(data:x;y)}}.d{}/* e */p{margin:0 1px}';
  assert.deepEqual(laid(text), [
    '@media (min-width:10px) {',
    ' a:hover,b>c {',
    '  color: red;',
    '  background: url(data:x;y)',
    ' }',
    '}',
    '.d {}',
    '/* e */',
    'p {',
    ' margin: 0 1px',
    '}',
  ]);
  for (const cut of ['a{', 'a{b:"', '}', '', 'a{b:url(', '/*']) assert.doesNotThrow(() => laid(cut), cut);
});
