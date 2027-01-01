// What decided something in a loop over a text, a Map or a list, in the calculations behind a text that was handed out
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sliceInCore } from '../src/source-slice.js';
import { threadsOf } from '../src/taint.js';
import { skip as noCore } from './built-core.js';
import { run, skip as noHook } from './hook.js';

const skip = noHook || noCore;
/** What each place in the bytecode that decided something was decided by */
async function decisionsOf(code) {
  const source = `const r = Math.random(); let h = 7;\n${code}\nSymbol.for('=' + h);`;
  const { records } = (await run(source, true, undefined, ['--steps'])).recording;
  const isHanded = (v) => typeof v === 'string' && v.startsWith('=');
  const { decisions } = sliceInCore([...records], threadsOf(records)[0], isHanded, {});
  const all = new Map();
  for (const { place, made_of: sources } of decisions)
    all.set(place, [...new Set([...(all.get(place) ?? []), ...sources])].sort());
  return [...all.values()];
}
const RANDOM = ['Math.random'];
const LOOPS = {
  'a text': [`for (const c of String(r)) if (c >= '.') h = h * 31 + c.charCodeAt(0) | 0;`, [RANDOM]],
  'a Map': [
    `for (const [k, v] of new Map([[1, r], [2, 3]])) if (v >= 0) h = h * 31 + k + v;`,
    [RANDOM, RANDOM, RANDOM, RANDOM], // Also whether the Map and each pair of it ended
  ],
  'a list': [`for (const v of [r, 2]) if (v >= 0) h = h * 31 + v;`, [RANDOM]],
  // Nobody knows what Array.from() put into a pair. Whether one ended is V8's own question and no source of anything.
  'pairs that a function of the language made': [
    `Array.from(new Map([[1, r], [2, 3]]), ([k, v]) => { if (v >= 0) h = h * 31 + k + v; });`,
    [['unknown: a field of an object']],
  ],
};
for (const [name, [code, sources]] of Object.entries(LOOPS))
  test(`what decided something in a loop over ${name}`, { skip }, async () => {
    assert.deepEqual(await decisionsOf(code), sources);
  });
