// What the README lets somebody do first: read the recorded VM in test/data with nothing but Node and core/, without a
// browser of ours and without the V8 test program.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { skip } from './built-core.js';

const ROOT = path.join(import.meta.dirname, '..');
const SAMPLE = path.join('test', 'data', 'first-vm.c1rec');

function c1(t, words, more = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-first-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const env = { ...process.env, C1_HOOK: path.join(data, 'none'), C1_SRC: path.join(data, 'none'), ...more };
  const { stdout, stderr, status } = spawnSync(process.execPath, ['src/cli.js', ...words, '--data', data], { cwd: ROOT, env, encoding: 'utf8' }); // prettier-ignore
  return { stdout, stderr, status, data };
}
const programOf = (text) => new Function(`${text}\nreturn vm;`)();

test('the recorded VM is read, and its program stands on lines of its own', { skip }, (t) => {
  const { stdout, stderr, status } = c1(t, ['vm', SAMPLE, 'code', '--plain']);
  assert.equal(status, 0, stderr);
  const at = stdout.indexOf('\nfunction vm(');
  assert.equal(JSON.parse(stdout.slice(0, at)).state, 'open'); // Nothing ran it here, and that is said
  assert.ok(stdout.slice(at).split('\n').length > 10);
  // FNV-1a of other texts than the recorded one, calculated by its definition
  const fnv = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 0x01000193), 0x811c9dc5 | 0);
  for (const input of ['hello world', '', 'c1']) assert.equal(programOf(stdout.slice(at))(input), fnv(input));
});

test('--out writes the program of a VM into a file', { skip }, (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-first-')), 'program.js');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const written = (...more) => {
    const { stdout, stderr, status } = c1(t, ['vm', SAMPLE, '--out', file, ...more]);
    assert.equal(status, 0, stderr);
    assert.equal(JSON.parse(stdout).result.more, undefined);
    return fs.readFileSync(file, 'utf8');
  };
  const whole = written();
  assert.equal(typeof programOf(whole), 'function');
  assert.equal(written('--limit', '5'), whole); // One that is longer than an answer is asked for in parts
});

test('without core/ it says what to build', (t) => {
  const { stderr, status } = c1(t, ['vm', SAMPLE], { C1_CORE: path.join(ROOT, 'none') });
  assert.equal(status, 1);
  assert.match(stderr, /cargo build --release -p c1-core-wasm/);
});
