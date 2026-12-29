// Which script made another one, from what the recording says of it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makerOf, WrittenTexts } from '../src/made-scripts.js';

const call = (api, name, args, value) => ({ api, name, value, arguments: args.map((one) => ({ value: one })) });
const made = (script, texts = new WrittenTexts(), { why = [], starter = {} } = {}) =>
  makerOf(script, { texts, why: () => why, starter: (url) => starter[url] });

test('a worker or a script from a blob was made by the script that made the blob', () => {
  const texts = new WrittenTexts();
  texts.add(call('URL', 'createObjectURL', [null], 'blob:a/1'), 7);
  texts.add(call('URL', 'createObjectURL', [null], 'blob:a/2'), undefined);
  assert.equal(made({ kind: 'blob', url: 'blob:a/1' }, texts), 7);
  assert.equal(made({ kind: 'blob', url: 'blob:a/2' }, texts), undefined);
  const why = [{ what: 'a script had been fetched' }, { who: { script: 9 } }];
  assert.equal(made({ kind: 'blob', url: 'blob:a/3' }, texts, { why }), 9);
});

test('a script in a frame was made by the script that wrote the HTML, unless two wrote the same', () => {
  const texts = new WrittenTexts();
  const frame = (text) => ({ kind: 'url', url: 'about:srcdoc', inline: true, text });
  texts.add(call('HTMLIFrameElement', 'set srcdoc', ['<p>\r\n<script>one()\r\n</script>']), 3);
  texts.add(call('Element', 'setAttribute', ['SrcDoc', '<script>two()</script>']), 4);
  texts.add(call('Element', 'setAttribute', ['title', '<script>three()</script>']), 4);
  assert.deepEqual(
    ['one()\n', 'two()', 'three()', ''].map((text) => made(frame(text), texts)),
    [3, 4, undefined, undefined],
  );
  texts.add(call('HTMLIFrameElement', 'set srcdoc', ['<script>two()</script>']), 3);
  assert.equal(made(frame('two()'), texts), undefined);
});

test('a worker without a blob was made by who started it, and a file by nobody', () => {
  const starter = { 'data:,1': [{ url: 'a.js', script: 5 }] };
  assert.equal(made({ kind: 'data', url: 'data:,1' }, undefined, { starter }), 5);
  assert.equal(made({ kind: 'url', url: 'https://a/b.js' }, undefined, { why: [{ who: { script: 5 } }] }), undefined);
  assert.equal(made({ kind: 'eval', url: '', stack: [{ script: 6 }] }), 6);
});
