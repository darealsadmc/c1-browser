// Everything the clean-up counts is told in the answer: each count has its words in src/deobfuscate-verbs.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { deobfuscate } from '../src/deobfuscate.js';
import { NAMES } from '../src/deobfuscate-verbs.js';
import { flatProgram, sumProgram } from './flat-programs.js';

test('every count in the source of the clean-up has a name', () => {
  const files = ['deobfuscate', 'unflatten', 'straighten', 'take-apart'];
  const text = files.map((name) => fs.readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8')).join('\n');
  const used = [...text.matchAll(/round\.(?:count\(|replace\(\w+, )'(\w+)'|counts\.(\w+) =/g)].map((m) => m[1] ?? m[2]);
  assert.ok(new Set(used).size > 8, used.join());
  assert.deepEqual([...new Set(used)].filter((name) => !Object.hasOwn(NAMES, name)), []); // prettier-ignore
});

test('every count of many programs has a name', async () => {
  const seen = new Set();
  for (let seed = 1; seed <= 20; seed++)
    for (const make of [flatProgram, sumProgram])
      for (const name of Object.keys((await deobfuscate(make(seed).source)).counts)) seen.add(name);
  assert.ok(seen.has('unflattened') && seen.has('copied') && seen.has('objects'), [...seen].join());
  assert.deepEqual([...seen].filter((name) => !Object.hasOwn(NAMES, name)), []); // prettier-ignore
});
