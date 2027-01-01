// A body in every form it can be read in, with the readings of the page at their place in it.
import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { bodyOf, formsOf } from '../src/body-forms.js';
import { textOfLine } from '../src/code-layout.js';

const bytes = (text) => new TextEncoder().encode(text);
const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
const hold = (field, more = {}) => ({
  from: 7,
  name: 'Navigator.userAgent',
  field,
  how: 'as it is',
  sure: true,
  ...more,
});
const marked = ({ text, sites }) => sites.map((s) => [text.slice(s.at, s.end), s.events.map((e) => e.name)]);

test('a body says which forms it has', () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
  for (const [body, type, forms] of [
    ['{"a":1}', '', ['JSON', 'Tree', 'Text', 'Hex']],
    [`{"d":"${base64({ screen: 1920 })}"}`, '', ['JSON', 'Tree', 'Decoded', 'Text', 'Hex']],
    ['a=1&b=2', '', ['Form', 'Text', 'Hex']],
    ['function a(){}', 'text/javascript', ['Code', 'Text', 'Hex']],
    [base64({ screen: 1920 }), '', ['Decoded', 'Text', 'Hex']],
    ['<p>hi</p>', 'text/html', ['Code', 'Text', 'Hex']],
    ['not found', 'text/html', ['Text', 'Hex']],
    ['<!doctype html><p>hi', '', ['Code', 'Text', 'Hex']],
    ['', '', ['Hex']],
  ])
    assert.deepEqual(formsOf(bytes(body), type), forms, body);
  assert.deepEqual(formsOf(PNG), ['Picture', 'Hex']);
  // A text can begin with the letters of a picture, and a sound with those of a WebP.
  assert.deepEqual(formsOf(bytes('BMW=1&a=2')), ['Form', 'Text', 'Hex']);
  assert.deepEqual(formsOf(bytes('GIF8 is a word')), ['Text', 'Hex']);
  for (const form of ['GIF89a=1&b=2', 'RIFF1234WEBP=1'])
    assert.deepEqual(formsOf(bytes(form)), ['Form', 'Text', 'Hex']);
  assert.deepEqual(formsOf(Buffer.from('RIFF\x04\0\0\0WAVEfmt ', 'latin1')), ['Sound', 'Hex']);
  const bmp = Buffer.alloc(60);
  bmp.write('BM');
  bmp.writeUInt32LE(40, 14);
  for (const picture of [bmp, Buffer.from('RIFF\x04\0\0\0WEBPVP8 ', 'latin1'), bytes('GIF89a\x01\0')])
    assert.deepEqual(formsOf(picture), ['Picture', 'Hex']);
  assert.deepEqual(formsOf(zlib.gzipSync('{"a":1}')), ['Hex']);
});

test('readings are marked at their value, in every form', () => {
  const ua = 'Mozilla/5.0 (Windows NT 10.0)';
  const inner = base64({ screen: { width: 1920 } });
  const body = bytes(JSON.stringify({ context: { userAgent: ua }, d: inner }));
  const holds = [
    hold('body context.userAgent'),
    hold('body d (base64).screen.width', { name: 'Screen.width' }),
    hold('address ua'), // Not in the body
  ];
  for (const as of ['JSON', 'Text'])
    assert.deepEqual(marked(bodyOf(body, { as, holds })), [
      [JSON.stringify(ua), ['Navigator.userAgent']],
      [JSON.stringify(inner), ['Screen.width']],
    ], as); // prettier-ignore
  assert.deepEqual(marked(bodyOf(body, { as: 'Decoded', holds })), [
    [JSON.stringify(ua), ['Navigator.userAgent']],
    ['1920', ['Screen.width']],
  ]);
  const form = bytes(`x=1&ua=${encodeURIComponent(ua)}&d=${encodeURIComponent(inner)}`);
  const more = [hold('body ua'), hold('body d (base64).screen.width', { name: 'Screen.width' })];
  assert.deepEqual(bodyOf(form, { holds: more }).fields.map((f) => [f.name, f.value, f.events?.[0].name]), [
    ['x', '1', undefined], ['ua', ua, 'Navigator.userAgent'], ['d', inner, 'Screen.width'],
  ]); // prettier-ignore
  assert.deepEqual(marked(bodyOf(form, { as: 'Text', holds: more })).map(([text]) => text), [
    encodeURIComponent(ua), encodeURIComponent(inner),
  ]); // prettier-ignore
});

test('a text keeps its lines and their numbers, a cut one its last letter', () => {
  const { text, layout } = bodyOf(bytes(`one\n${'x'.repeat(50)}\nthree`), { wide: 20 });
  assert.deepEqual([...layout.raw.number], [1, 2, 0, 0, 3]);
  assert.equal(textOfLine(text, layout, 4, { asIs: true }), 'three');
  const long = bodyOf(bytes('é'.repeat(1_000_001).padStart(1_000_002)), { as: 'Text' });
  assert.ok(long.cut && long.text.endsWith('é') && !long.text.includes('\ufffd'));
});
