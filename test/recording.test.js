import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { IDS, KINDS, readRecording, RecordingReader } from '../src/recording.js';

const here = import.meta.dirname,
  load = (n) => fs.readFileSync(path.join(here, 'data', n));
test('reads what the C++ writer wrote', () => {
  const { records, problems, complete } = readRecording(load('full.c1rec')),
    get = (k) => records.find((r) => r.kind === k).fields;
  assert.deepEqual(problems, []);
  assert.ok(complete);
  assert.equal(get('ScriptCompiled').source, 'var a = 1;//' + 'x'.repeat(2988));
  assert.equal(get('ClockRead').value, 1798484265288);
  assert.equal(get('CookieWrite').value, 'k=\uD800\u00e9');
  assert.deepEqual(get('CookieWrite').stack, [
    { script: 7, line: 10, column: 3 },
    { script: 7, line: 99, column: 1 },
  ]);
  assert.deepEqual([...get('RandomRead').value], [1, 2, 254, 255]);
  // Read in small pieces, as while the browser is still writing, it gives the same.
  const reader = new RecordingReader(),
    parts = [],
    whole = load('full.c1rec');
  for (let n = 0; n < whole.length; n += 13) parts.push(...reader.feed(whole.subarray(n, n + 13)));
  assert.deepEqual(parts, records);
  assert.deepEqual(reader.finish(), []);
  assert.ok(records.every((r) => r.process === 42));
  assert.deepEqual([...new Set(records.map((r) => r.stream))], [1, 2]);
});
test('loss, damage and truncation are always reported', () => {
  const lossy = readRecording(load('lossy.c1rec'));
  assert.ok(!lossy.complete);
  assert.match(lossy.problems.join('\n'), /lost \d+ records|has no end/);
  const file = load('full.c1rec');
  for (let n = 8; n < file.length; n += 37) assert.ok(!readRecording(file.subarray(0, n)).complete, `cut at ${n}`);
  const bad = Buffer.from(file);
  bad[60] ^= 1;
  assert.match(readRecording(bad).problems.join('\n'), /damaged record/);
  assert.throws(() => readRecording(Buffer.from('not a recording')), /Not a C1 recording/);
});
test('JavaScript and C++ agree on every number', () => {
  const h = fs.readFileSync(path.join(here, '../engine/record_format.h'), 'utf8');
  const table = (name) =>
    Object.fromEntries(
      [...new RegExp(`enum class ${name}[^{]*\\{([^}]*)\\}`).exec(h)[1].matchAll(/k(\w+) = (\d+)/g)].map((m) => [
        m[2],
        m[1],
      ]),
    );
  assert.deepEqual(table('Kind'), KINDS);
  assert.deepEqual(table('Id'), IDS);
});
test('cookie writes keep their value, caller and size', () => {
  const { records, problems } = readRecording(load('cookies.c1rec')),
    [a, b, c, d] = records.filter((r) => r.kind === 'CookieWrite').map((r) => r.fields);
  assert.deepEqual(problems, []);
  assert.equal(a.value, 'sid=abc; path=/; secure');
  assert.equal(a.result, 1);
  assert.deepEqual(a.stack, [
    { script: 5, line: 1, column: 2 },
    { script: 5, line: 2, column: 2 },
  ]);
  assert.equal(b.value, 'k=\uDC00\u4e2d');
  assert.equal(b.result, 0);
  assert.deepEqual(b.stack, []);
  assert.equal(c.value, '');
  assert.ok(!('domain' in c));
  assert.ok(!('result' in c));
  assert.equal(c.expires, 1.5e12);
  assert.equal(d.name, 'n'.repeat(1000));
  assert.equal(d.value, 'v'.repeat(9000));
  assert.equal(d.path.length, 1000);
  assert.equal(d.stack.length, 64);
  assert.equal(d.count, 250);
});
