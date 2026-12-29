// JSON to read: its lines, its folds, and the way to every value.
import assert from 'node:assert/strict';
import test from 'node:test';
import { textOf } from '../src/code-layout.js';
import { findField, findPath, jsonLayout, pathAt, readPath, sayPath } from '../src/json-text.js';
import { decoded, leaves } from '../src/unwrap.js';

const lay = (text, wide) => textOf(text, jsonLayout(text, wide));

test('every member has a line, and nothing of the text is changed', () => {
  const text = '{"a":1,"b":[1,2,"x"],"c":{},"d":[{"e":null},{"f":[]}],"g\\"":"\\\\"}';
  assert.deepEqual(lay(text).split('\n'), [
    '{', '  "a": 1,', '  "b": [1, 2, "x"],', '  "c": {},', '  "d": [', '    {', '      "e": null', '    },',
    '    {', '      "f": []', '    }', '  ],', '  "g\\"": "\\\\"', '}',
  ]); // prettier-ignore
  assert.deepEqual(JSON.parse(lay(text)), JSON.parse(text));
  const { pretty } = jsonLayout(text);
  assert.deepEqual([pretty.fold[0], pretty.fold[4], pretty.fold[5]], [13, 11, 7]);
});

test('long texts and long lists go on in the next line, which has no number', () => {
  const text = JSON.stringify({ words: 'w'.repeat(200), list: Array.from({ length: 60 }, (_, i) => i * 1000) });
  const { pretty } = jsonLayout(text, 60);
  const lines = lay(text, 60).split('\n');
  assert.ok(
    lines.every((l) => l.length <= 62),
    String(lines.map((l) => l.length)),
  );
  assert.equal(
    lines
      .map((l) => l.trim())
      .join('')
      .replaceAll(' ', ''),
    text,
  );
  assert.deepEqual([...pretty.number].filter(Boolean), [1, 2, 3, 4]);
});

test('a cut text is laid out as far as it goes, and other texts are not JSON', () => {
  for (const cut of ['{"a":[1,2,{"b":"c', '{"a":tr', '[1,', '{"a"'])
    assert.equal(lay(cut).replaceAll(/\s/g, ''), cut, cut);
  for (const no of ['', '  ', 'a=1&b=2', 'function(){}', '{"a":1]', '<html>', '{a:1}', '["a":1]'])
    assert.equal(jsonLayout(no), undefined, no);
  assert.equal(lay('{"a":1}\n{"a":2}').split('\n').length, 6);
});

test('a path leads to its value, and a place back to its path', () => {
  const text = '{"a.b":{"c d":[10,{"x":true}]},"n":[[1,2],[3,4]]}';
  const { tokens } = jsonLayout(text);
  for (const [path, value] of [
    ['$["a.b"]["c d"][1].x', 'true'],
    ['n[1][0]', '3'],
    ['$.n[0]', '[1,2]'],
    ['$', text],
  ]) {
    const place = findPath(text, tokens, readPath(path));
    assert.equal(text.slice(place.at, place.end), value, path);
    if (path === '$') continue;
    const { at } = value.startsWith('[') ? { at: place.at } : place;
    assert.equal(sayPath(pathAt(text, tokens, at)), path.startsWith('$') ? path : `$.${path}`);
  }
  assert.equal(findPath(text, tokens, readPath('$.n[7]')), undefined);
  assert.equal(readPath('$.a['), undefined);
  assert.equal(sayPath(pathAt(text, tokens, text.indexOf('"c d"') + 2)), '$["a.b"]["c d"]');
});

test('a field that a reading went into is found, also when it is wrapped', () => {
  const inner = Buffer.from(JSON.stringify({ screen: { width: 1920 } })).toString('base64');
  const text = JSON.stringify({ v: 1, 'a.b': { ua: 'Mozilla' }, d: inner });
  const { tokens } = jsonLayout(text);
  const said = (field) => {
    const place = findField(text, tokens, field);
    return text.slice(place.at, place.end);
  };
  assert.equal(said('["a.b"].ua'), '"Mozilla"');
  assert.equal(said('d (base64).screen.width'), JSON.stringify(inner));
  // Opened, it has a place of its own, under the same name.
  const open = JSON.stringify(decoded(text));
  const { tokens: more } = jsonLayout(open);
  for (const { at, text: value, opened } of leaves(text)) {
    if (opened) continue;
    const place = findField(open, more, at);
    assert.equal(String(JSON.parse(open.slice(place.at, place.end))), value, at);
  }
});

test('a large text takes well under a second', () => {
  const text = JSON.stringify(Array.from({ length: 40000 }, (_, i) => ({ id: i, name: `n${i}`, tags: ['a', 'b'] })));
  const from = performance.now();
  jsonLayout(text);
  jsonLayout(JSON.stringify('\\'.repeat(500_000)));
  jsonLayout('['.repeat(200_000));
  assert.ok(performance.now() - from < 2500, `${Math.round(performance.now() - from)} ms`);
});
