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

test('what was asked for is in the file, not always the code', (t) => {
  const { dir } = desk(t);
  const build = (name, value) => {
    const file = path.join(dir, `${name}.wasm`);
    const code = `i32.const ${value}`;
    fs.writeFileSync(file, buildModule({ functions: [{ name: 'one', results: 'i32', code }] }));
    return file;
  };
  const [module, other] = [build('one', 1), build('other', 2)];
  const out = path.join(dir, 'out.txt');
  for (const what of ['summary', 'functions', 'graph', 'calls', 'check', 'run', 'compare']) {
    const words = ['wasm', module, what, ...(/graph|run/.test(what) ? ['0'] : [])];
    const more = what === 'compare' ? ['--against', other] : [];
    const { result } = command(dir, ...words, ...more, '--out', out);
    const answer = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(answer, command(dir, ...words, ...more).result, what);
    assert.equal(result.in_the_file, `the answer of wasm ${what} as JSON`);
  }
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).changed, 1);
});

test('compare_code writes its changes when that was asked for', (t) => {
  const { dir, file } = desk(t);
  const [first, second] = [file('a.js', 'function run(a) { return a + 1; }'), file('b.js', 'function run(a) { return a + 2; }')]; // prettier-ignore
  const out = path.join(dir, 'out.txt');
  const words = ['compare_code', first, second, '--show', 'changes'];
  command(dir, ...words, '--out', out);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), command(dir, ...words).result);
});
