// What stands in a font, a sound, a module and a data: address, read from the bytes alone.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bodyOf, fileIn, formsOf } from '../src/body-forms.js';
import { readDataAddress } from '../src/data-address.js';
import { fontOf } from '../src/font-tables.js';
import { lengthOfSound } from '../src/sound-length.js';
import { wasmSections } from '../src/wasm-sections.js';
import { MP3, OPUS, png, TTF, wav, WOFF, WOFF2 } from './files.js';
import { pageModule } from './page-files.js';
import { randomModule } from './wasm-build.js';

const { fileOfCall, partsOf } = await pageModule('file-parts.js');
const letters = (text) => Buffer.from(text, 'latin1');

test('a font says its name, its glyphs and its characters, in every way it is written', async () => {
  for (const font of [TTF, WOFF, WOFF2]) {
    const { format } = fileIn(font);
    assert.deepEqual(await fontOf(font, format), {
      characters: [0x31, 0x41, 0x42, 0x61, 0xe001],
      glyphs: 6,
      family: 'Boxes',
    });
    for (let size = 4; size < font.length; size += 7)
      await assert.doesNotReject(fontOf(font.subarray(0, size), format), `${format} cut at ${size}`);
    assert.deepEqual(formsOf(font), ['Font', 'Hex']);
  }
});

test('a sound says how long it is before it is unpacked', () => {
  const said = (bytes) => lengthOfSound(fileIn(bytes).format, bytes);
  assert.deepEqual(said(MP3), { rate: 16000, channels: 1, seconds: 0.504 });
  assert.deepEqual(said(OPUS), { rate: 48000, channels: 1, seconds: 0.4065 });
  const flac = Buffer.alloc(42);
  flac.write('fLaC');
  flac.set([0x0a, 0xc4, 0x42, 0xf0, 0, 1, 0x58, 0x88], 18); // 44,100 Hz, 2 channels, 88,200 samples
  assert.deepEqual(said(flac), { rate: 44100, channels: 2, seconds: 2 });
  for (const sound of [MP3, OPUS, flac])
    for (let size = 12; size < 60; size++)
      assert.doesNotThrow(() => lengthOfSound(fileIn(sound).format, sound.subarray(0, size)));
});

test('a module is listed by its sections', () => {
  const module = randomModule(7);
  const { rows, problems } = wasmSections(module);
  assert.deepEqual(problems, []);
  assert.equal(rows[0].at, 8);
  assert.equal(rows.find((s) => s.name === 'code').count, rows.find((s) => s.name === 'function').count);
  const cut = wasmSections(module.subarray(0, module.length - 3));
  assert.equal(cut.rows.length, 0);
  assert.match(cut.problems[0], /longer than the module/);
});

test('a file in its own address, and one that a call got or gave', () => {
  const read = (text) => {
    const { type, bytes } = readDataAddress(text);
    return [type, Buffer.from(bytes).toString('latin1')];
  };
  assert.deepEqual(read('data:text/css;base64,YXt9'), ['text/css', 'a{}']);
  assert.deepEqual(read('data:,a%20b%zz'), ['text/plain;charset=US-ASCII', 'a b%zz']);
  assert.deepEqual(read('data:image/gif;base64,R0lGO'), ['image/gif', 'GIF']); // Cut by the recorder
  assert.equal(readDataAddress('no data:,x'), undefined);
  const picture = png(3, 2);
  const address = `data:image/png;base64,${picture.toString('base64')}`;
  assert.deepEqual(Buffer.from(fileOfCall({ value: address }).bytes), picture);
  assert.equal(fileOfCall({ value: 1, args: ['x', address] }).type, 'image/png');
  assert.equal(fileOfCall({ value: undefined, args: [picture] }).bytes, picture);
  assert.equal(fileOfCall({ value: 'x', args: [letters('no file')] }), undefined);
});

test('a text that begins like a file stays a text, and a false type is told', () => {
  assert.deepEqual(formsOf(letters('a{color:red}'), 'text/css'), ['Code', 'Text', 'Hex']);
  assert.equal(fileIn(letters('GIF89a=1&b=2')), undefined);
  const { says, isText, format } = fileIn(letters('GIF89a=1&b=2'), 'image/gif');
  assert.deepEqual([says, isText, format], ['image/gif', true, undefined]);
  assert.equal(fileIn(png(1, 1), 'text/javascript').isOther, true);
  assert.equal(bodyOf(letters('a{b:c}'), { type: 'text/css' }).layout.pretty.size, 3);
});

test('the parts of a WAV file come without unpacking', async () => {
  const sound = wav([0, 16384, -16384, 0]);
  const { wave } = await partsOf('Sound', fileIn(sound), sound);
  assert.deepEqual([wave.rate, wave.high[1], wave.low[2]], [8000, 0.5, -0.5]);
});
