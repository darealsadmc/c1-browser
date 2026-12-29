// Every place of the readable code has to say where it comes from, and every place of the original where it went.
import assert from 'node:assert/strict';
import { SourceMap } from 'node:module';
import test from 'node:test';
import { CHOOSE, flattened, HOLD, PROGRAMS, WRITE } from '../bench/flattened.js';
import { deobfuscate } from '../src/deobfuscate.js';
import { Lines, sourceMapOf, SyncedSource } from '../src/synced-source.js';

const synced = async (source, options) => {
  const { places, code } = await deobfuscate(source, { ...options, places: true });
  return { places, code, view: new SyncedSource(places) };
};
// What stands at a place: the word or number there.
const wordAt = (text, place) => /^[\w$]+|^./.exec(text.slice(new Lines(text).position(place)))[0];

test('each line says where it comes from', async () => {
  const source = `function run(a){var b=a+1,c=2;return b?c:b}\nrun(5);`;
  const { view } = await synced(source);
  const lines = view.readable.text.split('\n').map((text, n) => [text.trim(), view.lines()[n]?.from]);
  assert.deepEqual(lines, [
    ['function run(a) {', '1:1'],
    ['var b = a + 1;', '1:21'],
    ['var c = 2;', '1:27'],
    ['return b ? c : b;', '1:31'],
    ['}', undefined],
    ['run(5);', '2:1'],
  ]);
});

test('a place of the original is found again, also in moved and copied code', async () => {
  const source = `function run(x) {
  var order = '2|0|1'.split('|'), n = 0;
  while (true) {
    switch (order[n++]) {
      case '0': second(x); continue;
      case '1': return third(x);
      case '2': first(x); continue;
    }
    break;
  }
}
run(1);`;
  const { code, view } = await synced(source);
  for (const name of ['first', 'second', 'third']) {
    const at = view.original.written(source.indexOf(`${name}(`));
    const { places, isExact } = view.toReadable(at);
    assert.equal(places.length, 1);
    assert.equal(isExact, true);
    assert.equal(wordAt(code, places[0]), name);
    assert.deepEqual(view.toOriginal(places[0]), { from: at, isMade: false });
  }
  const gone = view.toReadable(view.original.written(source.indexOf('order[n++]')));
  assert.equal(gone.isExact, false);
});

test('a value that was put in stands for the place that used it', async () => {
  const source = "const o = { 'aB': 7 }; function f(n) { return n * o['aB']; } console.log(f(0x10 + 1));";
  const { code, view } = await synced(source);
  const used = view.original.written(source.indexOf("o['aB']"));
  const { places, isExact } = view.toReadable(used);
  assert.equal(isExact, false, 'it was made for that place');
  assert.deepEqual(places.map((p) => wordAt(code, p)), ['7']); // prettier-ignore
  assert.deepEqual(view.toOriginal(places[0]), { from: used, isMade: true });
});

test('nothing is said of a place whose statement is gone', async () => {
  const source = 'function f(a) { if (!1) { never(a); } return a; }\nconsole.log(f(1));';
  const { view } = await synced(source);
  assert.deepEqual(view.toReadable(view.original.written(source.indexOf('never'))), { places: [], isExact: false });
  assert.throws(() => view.toReadable('9:1'), /LINE:COLUMN/);
});

// In flattened code nothing stays in its order. Every kept word has to stand where the original has the same word.
test('kept parts are the same in the original, whatever was done', async () => {
  let kept = 0;
  for (const program of Object.values(PROGRAMS)) {
    for (const choose of Object.keys(CHOOSE)) {
      for (const hold of Object.keys(HOLD)) {
        for (const write of Object.keys(WRITE).filter((name) => name !== 'mixed')) {
          const source = flattened(program, { choose, hold, write });
          const plain = await deobfuscate(source);
          const { code, places } = await synced(source);
          assert.equal(code, plain.code, 'the code is the same as without places');
          for (const { start, from, isMade } of places.nodes) {
            const [now, was] = [/^\w+/.exec(code.slice(start)), /^\w+/.exec(source.slice(from))];
            if (isMade || !now) continue;
            kept++;
            if (was) assert.equal(now[0], was[0], `${source}\n${code}`);
          }
          // Each block has a statement that stands in it alone.
          for (const text of Object.values(program.blocks)
            .map(([body]) => body.split(';')[0])
            .filter(Boolean)) {
            const { places: at, isExact } = new SyncedSource(places).toReadable(new Lines(source).written(source.indexOf(text, source.indexOf('while')))); // prettier-ignore
            assert.ok(isExact && at.length, `${text}\n${code}`);
          }
        }
      }
    }
  }
  assert.ok(kept > 5000, `${kept}`);
});

test('the source map says the same as the places', async () => {
  const source = `/* first line */\nfunction run(a){var bb=a+1,cc=2;\n return bb?cc:bb}\n;run(run(5));`;
  const { places, view } = await synced(source);
  const map = sourceMapOf(places, { file: 'readable.js', source: 'original.js' });
  assert.deepEqual(map.sourcesContent, [source]);
  const reader = new SourceMap(map);
  let checked = 0;
  const seen = new Map(places.nodes.map((node) => [node.start, node]).toReversed()); // The outer one counts
  for (const [start, { from }] of seen) {
    const now = view.readable.at(start);
    const was = view.original.at(from);
    const entry = reader.findEntry(now.line - 1, now.column - 1);
    assert.deepEqual([entry.originalLine + 1, entry.originalColumn + 1], [was.line, was.column]);
    assert.equal(entry.originalSource, 'original.js');
    checked++;
  }
  assert.ok(checked > 12);
});

test('a script with characters that mark places cannot be followed, and is made readable all the same', async () => {
  const { places, code } = await deobfuscate("var a = '\uE8A0';", { places: true });
  assert.equal(places, null);
  assert.match(code, /var a = /);
});
