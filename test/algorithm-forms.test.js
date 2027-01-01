// A known algorithm is found however a program writes it: each operand in a register of its own or all in one formula,
// with loops or without, its numbers in the code, as texts or in lists, products by halves or as sums of shifts. And a
// copy that calculates something else is never called certain. `C1_SEED` and `C1_COUNT` choose other programs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { algorithmsIn } from '../src/algorithms.js';
import { num } from '../src/formula.js';
import { ALGORITHMS, programsOf } from './algorithm-programs.js';
import { SAMPLES } from './algorithm-samples.js';
import { skip } from './built-core.js';
import { namedByCore } from './named-by-core.js';

/** Who names them: the core in JavaScript VMs, src/algorithms.js in WASM */
const WAYS = {
  'the core': { skip, named: namedByCore },
  WASM: { named: (programs) => programs.map(({ functions, initial }) => algorithmsIn(functions, initial)) },
};
const COUNT = Number(process.env.C1_COUNT ?? 12);
// The search for the key of a changed cipher takes the longest by far.
const countOf = (name) => (/^X?TEA/.test(name) ? Math.ceil(COUNT / 3) : COUNT);
const SEED = Number(process.env.C1_SEED ?? 1);
const u32 = (n) => n >>> 0;
const FINAL = 'MurmurHash3, final mix';

// What the samples of test/algorithm-samples.js give, whose results are checked against known digests
const argumentsOf = ({ m, s, text, key }, name) => (/TEA/.test(name) ? [text, key] : /^(MD|SHA|RIP)/.test(name) ? [m] : [s]); // prettier-ignore
const resultOf = ({ name, inputs }) => {
  const f = new Function(`${SAMPLES[name][0]}; return f;`)();
  return [f(...argumentsOf(inputs, name))].flat().join(':').split(':').map(Number).map(u32).join();
};
// With a product that nobody recognizes both orders of an FNV can be read from the same numbers.
const namesOf = (name) => (name.startsWith('FNV') ? [name, 'FNV-1a or FNV-1, 32 bit'] : [name]);
const surest = (found, name) => found.some((a) => namesOf(name).includes(a.name) && a.sure === 'strong');
// One round behind the other, a changed number in a late one leaves the rounds before it right. Then fewer letters than
// there are may be called compared, and that is no mistake.
const isBefore = ({ style, inputs }, found, name) =>
  style.isUnrolled &&
  found
    .filter((a) => namesOf(name).includes(a.name) && a.sure === 'strong')
    .every(({ compared }) => /letters/.test(compared) && parseInt(compared) < inputs.s.length);
const isCertain = (found, name) => surest(found, name) && (name !== 'MurmurHash3, 32 bit' || surest(found, FINAL));

for (const [who, way] of Object.entries(WAYS))
  for (const name of Object.keys(ALGORITHMS)) {
    test(`${name} in many forms, ${who}`, { skip: way.skip ?? false }, () => {
      const wrong = [];
      const count = { right: 0, changed: 0, found: 0, shapes: 0 };
      const all = [...programsOf(SEED, countOf(name), name)];
      const named = way.named(all);
      for (const [n, program] of all.entries()) {
        const { seed, isShape, isChanged, isSame, hasRun, isMixed, style } = program;
        const isOther = name === 'MurmurHash3, 32 bit' && (isMixed || style.isByWord);
        if ((!isChanged || isMixed) && name in SAMPLES && !isOther)
          assert.equal(program.result, resultOf(program), `program ${seed}`);
        const found = named[n];
        if (!hasRun)
          assert.ok(!found.some((a) => a.sure === 'strong' && a.in !== undefined), `${seed}: nothing was run`);
        if (isShape && !isChanged) count.shapes += found.some((a) => a.name === name);
        // Two runs of this one can begin with two numbers, of which only one is known.
        if (!hasRun || (isChanged ? isSame : isOther && isMixed)) continue;
        const certain = isCertain(found, name);
        count[isChanged ? 'changed' : 'right']++;
        count.found += certain;
        const says = found.map((a) => [a.name, a.sure, a.notCompared?.[0]]);
        if (certain === isChanged && !(certain && isBefore(program, found, name)))
          wrong.push({ seed, isChanged, says });
      }
      assert.deepEqual(wrong, []);
      // Without a run some forms hide a shape: its products by both halves of the constant, or small numbers alone.
      if (ALGORITHMS[name].isShape) assert.ok(count.shapes >= COUNT / 4, `${count.shapes} found`);
      else assert.ok(count.right > 0 && (count.changed > 0 || COUNT < 12), JSON.stringify(count));
    });
  }

for (const [who, way] of Object.entries(WAYS))
  test(`other code beside a cipher does not hide it, ${who}`, { skip: way.skip ?? false }, () => {
    const namedIn = (functions, initial) => way.named([{ functions, initial }])[0];
    for (const { functions, initial, isChanged, hasRun } of programsOf(SEED, 4, 'TEA')) {
      if (isChanged || !hasRun) continue;
      const [{ blocks }] = functions;
      blocks[0].body.push({ to: ['var', 'other'], f: ['&', ['var', 'n'], num(3)], pc: 0 });
      assert.ok(surest(namedIn(functions, initial), 'TEA'));
    }
    // The run of one cipher does not make the other one of it, though both have the same number.
    for (const { functions, initial, isChanged, hasRun } of programsOf(SEED, 4, 'XTEA'))
    if (hasRun && !isChanged) assert.deepEqual(namedIn(functions, initial).map((a) => a.name), ['XTEA']); // prettier-ignore
  });
