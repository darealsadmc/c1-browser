// log() of the console or round() of a Temporal.PlainTime: they have the name of a function of Math and are none.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (does, before) => (x) => `(function (x) {
  ${before}
  const c = [1, 5, 2, 3, 1, 9, 2, 3, 1, 2, 2, 5, 3, 1, 12, 2, 5, 4], s = [];
  let p = 0, h = x;
  while (true) switch (c[p++]) {
    case 1: s.push(c[p++]); break;
    case 2: { const b = s.pop(), a = h; h = ${does}; break; }
    case 3: h = h * 7 | 0; break;
    case 5: h = h ^ 85; break;
    case 4: return h;
  }
})(${x})`;
const quiet = { log: () => undefined };
// What the handler does, what comes before it, and what stands for the object from outside
const FORMS = {
  'log() of the console': ['a + b + String(console.log(a)).length', '', quiet],
  'log() taken out of the console': ['a + b + String(log(a)).length', 'const { log } = console;', quiet.log],
};
if (globalThis.Temporal) {
  const { Temporal } = globalThis;
  FORMS['round() of a time'] = [
    "a + b + t.round({ smallestUnit: 'hour' }).hour",
    "const t = Temporal.PlainTime.from('10:40');",
    Temporal.PlainTime.from('10:40'),
  ];
  FORMS['round() of a time that is made there'] = [
    "b + Temporal.PlainTime.from({ hour: 3, minute: (a & 31) + 20 }).round('hour').hour",
    '',
    Temporal,
  ];
  FORMS['abs() of a duration'] = ['b + Temporal.Duration.from({ hours: -(a & 7) - 1 }).abs().hours', '', Temporal];
}
const readingOfForm = async (source) => {
  const { chosen } = await chooseVm((await traceOf(source))[0], resultOf);
  assert.ok(chosen, 'a program is found');
  return decompile(chosen.lifted, chosen.explained);
};
for (const [name, [does, before, outside]] of Object.entries(FORMS))
  test(`called on what it belongs to: ${name}`, { skip }, async () => {
    const make = script(does, before);
    const { code, params } = await readingOfForm(make(6));
    assert.doesNotMatch(code, /Math/);
    const log = console.log;
    console.log = quiet.log; // The script itself writes to it
    try {
      for (const x of [6, 0, 41, -3]) {
        const given = params.map(({ value }) => (value === 6 ? x : typeof value === 'number' ? value : outside));
        assert.equal((0, eval)(`(${code})`)(...given), (0, eval)(make(x)), `${x}\n${code}`);
      }
    } finally {
      console.log = log;
    }
  });

test('a call to the console stays in the code, also when nobody uses what it gave', { skip }, async () => {
  const { code } = await readingOfForm(script('(console.log(a), a + b)', '')(6));
  assert.equal(code.match(/\.log\(/g)?.length, 4, code);
});

const OF_MATH = {
  'by its name': ['Math.max(a, b)', ''],
  'with another name for Math': ['M.max(a, b)', 'const M = Math;'],
  'taken out of Math': ['max(a, b)', 'const { max } = Math;'],
  'kept in an object of the script': ['o.max(a, b)', 'const o = { max: Math.max, k: 3 };'],
};
for (const [name, [does, before]] of Object.entries(OF_MATH))
  test(`a function of Math stays one: ${name}`, { skip }, async () => {
    const { code } = await readingOfForm(script(does, before)(6));
    assert.match(code, /Math\.max\(/);
  });
