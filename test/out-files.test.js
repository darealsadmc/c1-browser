// Commands with --out write the code into a file and still say everything else.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { SourceMap } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { buildModule } from './wasm-build.js';

const CLI = path.join(import.meta.dirname, '../src/cli.js');
const command = (dir, ...list) =>
  JSON.parse(execFileSync(process.execPath, [CLI, ...list, '--data', path.join(dir, 'data')], { encoding: 'utf8' }));

test('deobfuscate, compare_code and wasm write a file and tell the rest', (t) => {
  const { dir, file } = desk(t);
  const first = file('a.js', 'function run(a) { return a + 0x10; }\nrun(1);');
  const second = file('b.js', 'function go(b) { return b + 0x10; }\ngo(1);');
  const out = path.join(dir, 'out.js');

  const cleaned = command(dir, 'deobfuscate', first, '--out', out);
  assert.equal(cleaned.result.total, 4);
  assert.equal(cleaned.result.code, undefined);
  assert.equal(fs.readFileSync(out, 'utf8'), 'function run(a) {\n  return a + 16;\n}\nrun(1);');

  const plain = command(dir, 'deobfuscate', first, '--out', out, '--map', `${out}.map`, '--plain');
  assert.equal(plain.map, undefined);
  assert.match(fs.readFileSync(out, 'utf8'), /\n\/\/# sourceMappingURL=out\.js\.map\n$/);
  const map = JSON.parse(fs.readFileSync(`${out}.map`, 'utf8'));
  assert.deepEqual([map.file, map.sources], ['out.js', ['a.js']]);
  assert.equal(new SourceMap(map).findEntry(3, 0).originalLine, 1);

  const compared = command(dir, 'compare_code', first, second, '--out', out);
  assert.equal(compared.result.renamed, 2);
  assert.match(fs.readFileSync(out, 'utf8'), /function run\(a\)/);

  const wasm = command(dir, 'wasm', path.join(import.meta.dirname, 'data/hashes-Os.wasm'), '--out', out);
  assert.ok(wasm.result && !wasm.result.code);
  assert.ok(fs.statSync(out).size > 1000);
});

test('what was asked for is in the file, not always the code', { todo: 'Readable WASM functions' }, (t) => {
  const { dir } = desk(t);
  const module = path.join(dir, 'one.wasm');
  fs.writeFileSync(module, buildModule({ functions: [{ name: 'one', results: 'i32', code: 'i32.const 1' }] }));
  const file = (what) => {
    const out = path.join(dir, `${what}.txt`);
    command(dir, 'wasm', module, what, '--out', out);
    return fs.readFileSync(out, 'utf8');
  };
  assert.notEqual(file('functions'), file('code'));
});
