// A copy of MurmurHash3 with another word in one place gives another hash. In its first round, or by accident in a
// few, the numbers are still those of the standard. A share of the rounds is not the whole calculation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip } from './hook.js';

const { code } = programs.murmur3;
const TURN = '(h << 13) | (h >>> 19)';
const hash = (source, text) => new Function(`${source}; return f;`)()(text);

for (const [name, other, text, count] of [
  ['the original', TURN, 'hello world'],
  ['a turn by 12', '(h << 12) | (h >>> 20)', 'hello world'],
  ['a turn that takes in another word', '(k << 13) | (h >>> 19)', 'hello world', '1 of 11 rounds'],
  ['a turn that keeps the sign', '(h << 13) | (h >> 19)', 'abc', '2 of 3 rounds'],
])
  test(`only the original is certain: ${name}`, { skip }, async () => {
    assert.ok(code.includes(TURN));
    const source = code.replace(TURN, other);
    const isOriginal = hash(source, text) === hash(code, text);
    const [records] = await traceOf(compile(source, { seed: 3 }).source([text]));
    const vm = await vmOf(records);
    const { algorithms } = programOf(vm);
    const found = algorithms.find((a) => a.name === 'MurmurHash3, 32 bit');
    assert.equal(found.sure === 'strong', isOriginal, JSON.stringify(found));
    if (count) assert.match(found.notCompared.join(), new RegExp(`only ${count} in the recording`));
  });
