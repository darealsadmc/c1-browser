// Each operation of a VM is recorded with one value, and its decompiled program has to be right for all others.
import assert from 'node:assert/strict';
import test from 'node:test';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const VALUES = [
  0,
  -0,
  1,
  -5,
  0.1,
  2 ** 32 - 1,
  1e21,
  NaN,
  -Infinity,
  '',
  '7',
  'x',
  ' 2 ',
  null,
  undefined,
  true,
  false,
];
const DOES = [
  'v + 5 + 5', 'v + -5', 'v - -5', "v + 'a' + 'b'", "'a' + v + 1", '1 + v', 'v + 0.1 + 0.2', 'v * 3 / 7', 'v / 3 * 7', 'v % 7',
  '-v', '-(-v)', '+v', '~v', '!v', '!!v', 'v ? 1 : 0', '(v | 0) + 5 + 5', '(v >>> 0) + 4294967295 + 1', 'v ** 2 ** 2', '(-v) ** 3',
  'v < 5', '!(v < 5)', 'v >= 5', 'v == null', 'v != null', 'v === undefined', 'v == 1', 'typeof v', '[10, 11, 12][v]', "({ 2: 'two', x: 3 })['2'] + v",
  'String(v) + 1', 'v && 5', 'v || 5', 'v ?? 5', '(r[3] = v, r[3]++, r[3])', '(r[3] = v, r[3]--)', '(r[3] = v, r[3] += 1, r[3])', 'Math.max(v, 1)', 'v << 33',
]; // prettier-ignore

// Three instructions: r1 = f(r0), r2 = [r1, r0], give r2.
const vm = (does, input) => `(function (code, v0) {
  const r = [v0, 0, 0, 0];
  let i = 0;
  while (true) {
    switch (code[i++]) {
      case 0: { const v = r[code[i++]]; r[code[i++]] = ${does}; break; }
      case 1: r[code[i++]] = [r[code[i++]], r[code[i++]]]; break;
      case 2: r[code[i++]] = code[i++]; break;
      case 3: if (r[code[i++]] < 3) i = 6; break;
      case 4: r[code[i]] = r[code[i]] + 1; i++; break;
      case 5: return r[code[i++]];
    }
  }
})([2, 1, 0, 2, 2, 0, 4, 2, 3, 2, 0, 0, 1, 1, 2, 1, 0, 5, 2], ${input})`;
const written = (v) => (Object.is(v, -0) ? '-0' : typeof v === 'string' ? JSON.stringify(v) : String(v));

const resultOf = (does) => {
  try {
    return does();
  } catch (e) {
    if (e.message.startsWith('open: ')) return null;
    throw e;
  }
};
for (const seen of [3, '7', null]) {
  test(`every operation, recorded with ${written(seen)}, is right for every value`, { skip }, async () => {
    const wrong = [];
    for (const does of DOES) {
      const [records] = await traceOf(vm(does, written(seen)));
      const lifted = lift(records);
      const { code, params } = decompile(lifted, explain(lifted));
      const at = params.findIndex((p) => Object.is(p.value, seen));
      if (at < 0) {
        wrong.push(`${does}: the input is no parameter\n${code}`);
        continue;
      }
      // What was recorded stands as a default, which would take the place of `undefined`.
      const bare = code.replace(/^function vm\(.*\)/, `function vm(${params.map((p) => p.name)})`);
      const again = new Function('stopped', 'unexplained', `return (${bare})`)(
        (why) => {
          throw new Error(`open: ${why}`);
        },
        () => {
          throw new Error('open: not explained');
        },
      );
      for (const v of VALUES) {
        const got = resultOf(() => again(...params.map((p, n) => (n === at ? v : p.value))));
        if (got === null) continue; // It says that nobody saw this way, or that it is not explained
        const right = new Function('v', 'r', `return [${does}, v]`)(v, []);
        if (!Object.is(got?.[0], right[0]) || !Object.is(got?.[1], right[1]))
          wrong.push(`${does} for ${written(v)}: ${written(got?.[0])} instead of ${written(right[0])}\n${code}`);
      }
    }
    const short = [...new Map(wrong.map((w) => [w.split(' for ')[0], w])).values()];
    assert.equal(wrong.length, 0, `${wrong.length} wrong:\n${short.slice(0, 12).join('\n')}`);
  });
}
