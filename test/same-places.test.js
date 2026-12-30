// Whether two numbers name the same place of a list, where the recording saw only one answer: the program asks for it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const LIST = [4, 8, 15, 16, 23, 42, 7, 9, 11, 13];
const script = (handler, x) => `(function (x) {
  const c = [1, 7, 3, 1, 9, 2, 8, 1, 10, 3, 4, 8, 2, 8, 3, 5], d = ${JSON.stringify(LIST)};
  let p = 0, h = 77;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: h = h ^ 3; break;
    case 3: h = h * 3 | 0; break;
    case 5: return h;
    case 8: h = Math.imul(h, 31) + (d[c[p++]] | 0) | 0; break;
    case 10: { const a = c[p++], b = c[p++]; ${handler}; h = h | 0; break; }
  }
})(${JSON.stringify(x)})`;
const run = (source) => (0, eval)(source); // Our own code, see above
const CASES = {
  'two writes, then a read of the first': 'd[x[1]] = 500; d[x[2]] = 600; h += d[x[1]]',
  'the second place is a constant': 'd[x[1]] = 500; d[3] = 600; h += d[x[1]]',
  'the first place comes from the program': 'd[a] = d[b]; d[x[1]] = h; h += d[a]',
  'three writes': 'd[x[1]] = 500; d[x[2]] = 600; d[x[3]] = 700; h += d[x[1]]',
  'one write and a read of another place': 'd[x[1]] = 500; h += d[x[2]]',
};
const INPUTS = [[5, 4, 7, 8], [6, 1, 7, 9], [5, 7, 7, 8], [5, 3, 3, 3], [5, 4, '4', 8], [5, '4', 4, 8], [5, 7, 8, '7'], [1, '3', 5, 6]]; // prettier-ignore

for (const [name, handler] of Object.entries(CASES))
  test(`the program is right or stops: ${name}`, { skip }, async () => {
    const choice = await chooseVm((await traceOf(script(handler, INPUTS[0])))[0], resultOf);
    assert.equal(readingOf(choice).state, 'checked');
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const made = new Function('stopped', `return ${code}`)((why) => {
      throw Object.assign(new Error(why), { isStop: true });
    });
    const valueFor = (x) => ({ f, value }) => {
      if (value?.what === 'Array') return [...LIST];
      return f?.[0] === 'cell' && /\.a0$/.test(f[1][1]) ? x[f[2][1]] : value;
    }; // prettier-ignore
    const said = INPUTS.map((x) => {
      try {
        assert.equal(made(...params.map(valueFor(x))), run(script(handler, x)), `with ${JSON.stringify(x)}\n${code}`);
        return 'right';
      } catch (error) {
        if (!error.isStop) throw error;
        return 'stops';
      }
    });
    assert.deepEqual(said.slice(0, 2), ['right', 'right'], code);
  });

// The same for fields with a name. Each is recorded with an input that names a field which was just written.
const NAMED = {
  'an object that the instruction makes': 'const o = {}; o.v = 3; o.w = 1; h = h * 3 + (o[x] ?? 0)',
  'an object that is kept': 'k.v = h & 7; k.w = 1; h = h * 3 + (k[x] ?? 0)',
  'the input names the place that is written': "k[x] = 9; h = h * 3 + (k.v ?? 0) + (k['w'] ?? 0)",
  'a list that gets a field': 'd.v = 3; h = h * 3 + (d[x] ?? 0)',
};
for (const [name, handler] of Object.entries(NAMED))
  test(`the program is right or stops when the input names a field: ${name}`, { skip }, async () => {
    const source = (x) => script(handler, x).replace('let p = 0', 'const k = {}; let p = 0');
    const choice = await chooseVm((await traceOf(source('v')))[0], resultOf);
    const reading = readingOf(choice);
    assert.match(reading.state, /^(checked|fits)$/, String(reading.why));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const at = params.findIndex((p) => p.value === 'v');
    assert.ok(at >= 0, code);
    const said = ['v', 'w', 'q', 'zz', 0, 2].map((x) => {
      let why;
      const made = new Function('stopped', `return ${code}`)((words) => {
        why = words;
        throw new Error(words);
      });
      const objects = { Array: () => [...LIST], Object: () => ({}) };
      const given = params.map(({ value }, n) => (n === at ? x : (objects[value?.what]?.() ?? value)));
      try {
        assert.equal(made(...given), run(source(x)), `with ${JSON.stringify(x)}\n${code}`);
        return 'right';
      } catch (error) {
        if (!why) throw error;
        return 'stops';
      }
    });
    assert.equal(said[0], 'right', code);
  });
