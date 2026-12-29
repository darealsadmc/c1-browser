// What a name stands for and where it stands, in scripts small enough to count by hand.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Bindings } from '../src/bindings.js';

// Writes the new name over every place, as a view shows it.
function renamed(text, bindings, thing, name) {
  let out = text;
  for (const { at, end, isShort } of bindings.placesOf(thing).toReversed())
    out = out.slice(0, at) + (isShort ? `${text.slice(at, end)}: ${name}` : name) + out.slice(end);
  return out;
}
const rename = (text, at, name) => {
  const all = new Bindings(text);
  return renamed(text, all, all.at(at), name);
};

test('a function is renamed where it is declared and called, and not where another one has its name', () => {
  const text = 'function f(a){ return a } f(1); { let f = 2; f++ } x.f(); y({ f: f });';
  assert.equal(
    rename(text, 9, 'pick'),
    'function pick(a){ return a } pick(1); { let f = 2; f++ } x.f(); y({ f: pick });',
  );
  const { kind, start, end, uses } = new Bindings(text).at(9);
  assert.deepEqual([kind, start, end, uses], ['function', 0, 25, 3]);
});

test('a variable that holds one function is that function, and one that is written again is a variable', () => {
  const all = new Bindings('const a = () => 1; a(); let b = () => 1; b = 2;');
  assert.deepEqual([all.at(6).kind, all.at(19).kind], ['function', 'function']);
  assert.deepEqual([all.at(28).kind, all.at(28).start], ['variable', 28]);
});

test('parameters and short properties keep their meaning', () => {
  assert.equal(
    rename('function f(q){ return { q, r: q.q } }', 11, 'key'),
    'function f(key){ return { q: key, r: key.q } }',
  );
  assert.equal(rename('const { q = 1 } = o; q', 8, 'key'), 'const { q: key = 1 } = o; key');
});

test('a place without a name of the script stands for nothing', () => {
  const all = new Bindings('window.a = b + "c"');
  for (const at of [0, 7, 11, 16]) assert.equal(all.at(at), undefined);
  assert.deepEqual(all.placesOf({ kind: 'variable', start: 5, end: 6 }), []);
});
