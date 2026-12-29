// Known algorithms in decompiled code: the right name, how sure it is, and no name for code that only looks like one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { tablesIn } from '../src/algorithms.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { run, skip } from './hook.js';

async function algorithmsOf(code, args) {
  const { recording } = await run(compile(code, { merged: true }).source(args), true, null, ['--steps']);
  const lifted = lift(recording.records);
  const made = decompile(lifted, explain(lifted));
  return { found: made.algorithms.map((a) => `${a.name.replace(/, .*/, '')} ${a.sure}`), code: made.code };
}

test('hashes and ciphers are named in the code', { skip }, async () => {
  for (const [name, { code, seen, is }] of Object.entries(programs)) {
    const { found, code: text } = await algorithmsOf(code, seen);
    const [sure] = found;
    if (!is) assert.deepEqual(found, [], name);
    else assert.equal(sure, `${is} ${is === 'djb2' ? 'possible' : 'strong'}`, name);
    assert.ok(found.every((f) => f.startsWith(is)), `${name}: ${found}`); // prettier-ignore
    if (is) assert.match(text, new RegExp(`// ${is}`));
  }
});

test('a changed copy is not called strong', { skip }, async () => {
  const { code, seen } = programs.murmur3;
  const other = code.replace('0x1b873593', '0x1b873595').replace('0x85ebca6b', '0x85ebca6d');
  assert.notEqual(other, code);
  const { found } = await algorithmsOf(other, seen);
  assert.deepEqual(found, ['MurmurHash3 likely', 'MurmurHash3 possible']);
});

test('tables are known by what stands in them', () => {
  const crc = (n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    return c; // With its sign, as programs often keep it
  };
  const initial = (entries) => ({ cells: new Map(entries.map(([n, v]) => [`7.${n}`, v])) });
  const names = (entries) => tablesIn(initial(entries)).map((t) => t.name);
  assert.deepEqual(names([3, 9, 77, 100, 101, 200, 255, 4].map((n) => [n, crc(n)])), ['CRC-32 table']);
  // The first numbers of the S-box and of the constants of MD5 and SHA-256, as the standards print them.
  assert.deepEqual(names([0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5].map((v, n) => [n, v])), ['AES S-box']);
  const md5 = [0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501];
  assert.deepEqual(names(md5.map((v, n) => [n, v])), ['MD5']);
  const sha = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5];
  assert.deepEqual(names(sha.map((v, n) => [n, v])), ['SHA-256']);
  // Too few, or one that is wrong.
  assert.deepEqual(names(md5.slice(1).map((v, n) => [n + 1, v])), []);
  assert.deepEqual(names([...md5, 1].map((v, n) => [n, v])), []);
});
