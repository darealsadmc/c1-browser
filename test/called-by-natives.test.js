// Programs whose functions are not called by themselves but by the language: call(), apply(), bind(), the methods of a
// list and the like. The code has to give what the script gives, for the recorded input and for others.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { OpenTrace } from '../src/open-vm.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';

const options = { skip: noHook || noCore, timeout: 300_000 };
/** A function of the program is made with `1, <address>`, and `2` does `calls` with it as `f`. */
const machine = (
  calls,
  { mode = '', regs = '[a, b]', program = [3, 4, 5, 4, 6], more = '' } = {},
) => `(function (x, y) {
  ${mode}
  const c = [1, 4, 2, 0, ${program}];
  const call = (at) => function (a, b) { const regs = ${regs}; let p = at, acc = 0, f; while (true) switch (c[p++]) {
    case 1: f = call(c[p++]); break;
    case 2: return ${calls};
    case 3: acc = (regs[0] | 0) * 3; break;
    case 4: acc = acc + (regs[1] | 0); break;
    case 5: acc = acc ^ 21; break;
    case 6: return acc;
    ${more} } };
  return call(0)(x, y); })(5, 9)`;
const CALLS = {
  'call()': 'f.call(null, x, y)',
  'call() several times': "f.call(null, x, y) + ',' + f.call(null, y) + ',' + f.call()",
  'call() beside a call': "f(y, x) + ',' + f.call(null, x, y)",
  'call() with a list': 'f.call(null, ...[x, y])',
  'call() and a list that is longer': "f.call(null, ...[x, y, 3]) + ',' + f.call(null, x, ...[y])",
  'apply()': 'f.apply(null, [x, y])',
  'apply() several times': "f.apply(null, [x, y]) + ',' + f.apply(null, [y]) + ',' + f.apply(null)",
  'apply() of call()': 'f.call.apply(f, [null, x, y])',
  'Reflect.apply()': 'Reflect.apply(f, null, [x, y])',
  'bind()': 'f.bind(null, x)(y)',
  'bind() of nothing': "f.bind()(x, y) + ',' + f.bind(null)(y, x)",
  'bind() with all': 'f.bind(null, x, y)()',
  'bind() that is kept': "((g) => g(y) + ',' + g(4))(f.bind(null, x))",
  'call() of what bind() gave': 'f.bind(null, x).call(null, y)',
  'map() of what bind() gave': '[x, y].map(f.bind(null, 2)).join()',
  'map()': '[x, y].map(f).join()',
  'forEach()': '[x, y].forEach(f) + x',
  'filter()': '[x, y].filter(f).length',
  'find()': '[x, y].find(f)',
  'some() and every()': "[x, y].some(f) + ',' + [x, y].every(f)",
  'reduce()': '[x, y, 3].reduce(f)',
  'reduce() from a value': '[x, y, 3].reduce(f, 1)',
  'sort()': '[x, y, 3].sort(f).join()',
  'flatMap()': '[x, y].flatMap(f).join()',
  'Array.from()': 'Array.from([x, y], f).join()',
  'replace()': "('a' + x).replace('a', f)",
  'a list of numbers': 'new Uint8Array([x, y]).map(f).join()',
  'a Map': '(new Map([[x, y]]).forEach(f), x)',
};
async function open(script) {
  const [records] = await traceOf(script);
  const vm = await new OpenTrace(records).choose({ runScript: resultOf });
  const { source } = vm.script(1);
  return { source, ...vm.about };
}
/** What the machine says of itself, and that it is right */
async function check(script) {
  const { source, reading, score } = await open(script);
  assert.equal(score.stepsExplained, score.steps, source);
  assert.match(reading.state, /^(checked|assumed)$/, `${reading.why}\n${source}`);
  assert.equal(String(runInNewContext(source)), String(runInNewContext(script)), source);
}
for (const [name, calls] of Object.entries(CALLS))
  for (const mode of ['', "'use strict';"])
    test(`${name} ${mode ? 'in strict code' : 'in sloppy code'}`, options, async () => {
      await check(machine(calls, { mode }));
    });
// Each of them gives another number of arguments, and the function asks for it.
const COUNTS = {
  'call()': "f.call(null, x, undefined) + ',' + f.call(null, y) + ',' + f.call()",
  'apply()': "f.apply(null, [x, undefined]) + ',' + f.apply(null, [y]) + ',' + f.apply(null)",
  'bind()': "f.bind(null, x)(undefined) + ',' + f.bind(null, y)()",
  'map()': "[x, y].map(f) + ',' + f(x)",
  'sort()': "[x, y].sort(f) + ',' + f(x)",
  'reduce()': "[x, y].reduce(f) + ',' + f(x)",
  'replace()': "('a' + x).replace('a', f) + ',' + f(x)",
};
for (const [name, calls] of Object.entries(COUNTS))
  for (const regs of ['arguments', '[...arguments]', '[a, b]'])
    for (const mode of ['', "'use strict';"])
      test(`${name} says how many there are, ${regs} ${mode}`, options, async () => {
        const more = 'case 7: acc = acc + regs.length * 100; break;';
        const script = machine(calls, { mode, regs, program: [3, 7, 4, 5, 4, 6], more });
        const { source, reading } = await open(script);
        if (reading.state === 'open' && /stopped\("not known|unexplained\(/.test(source)) return;
        assert.equal(String(runInNewContext(source)), String(runInNewContext(script)), source);
      });
// Here the program stays open: nobody saw where the arguments come from, the script wrote the function that calls it,
// or the function that runs is found only through two others.
const OPEN = ['(new Promise(f), x)', '[x, y].map((v) => f(v, 2)).join()', 'f.bind(null, x).bind(null, y)()'];
for (const calls of OPEN)
  test(`${calls} is right or stays open`, options, async () => {
    const script = machine(calls);
    const { source, reading } = await open(script);
    if (reading.state === 'checked') assert.equal(String(runInNewContext(source)), String(runInNewContext(script)));
    else assert.match(reading.state, /^(open|fits)$/, source);
  });
test('call() says what `this` is', options, async () => {
  const more = 'case 7: acc = acc + this.k; break;';
  await check(machine('f.call({ k: y }, x)', { mode: "'use strict';", program: [3, 7, 5, 7, 6], more }));
  await check(machine('f.apply({ k: y }, [x])', { program: [3, 7, 5, 7, 6], more }));
  await check(machine('f.bind({ k: y })(x)', { program: [3, 7, 5, 7, 6], more }));
});
// Here a function of the program is a number, and the handler gives it to the function that is the interpreter.
const START = {
  'call()': 'run.call(null, at, [v, 2])',
  'apply()': 'run.apply(null, [at, [v, 2]])',
  'Reflect.apply()': 'Reflect.apply(run, null, [at, [v, 2]])',
};
for (const [name, start] of Object.entries(START))
  test(`${name} of the interpreter itself`, options, async () => {
    const script = `(function (x, y) {
      const c = [1, 0, 2, 9, 1, 1, 2, 9, 3, 4, 5, 4, 6];
      function run(p, a) { let acc = 0, v; while (true) switch (c[p++]) {
        case 1: v = a[c[p++]]; break;
        case 2: { const at = c[p++]; acc = acc + ${start}; if (p > 7) return acc; break; }
        case 3: return 0;
        case 4: acc = (acc | 0) * 3 + a[0]; break;
        case 5: acc = acc ^ a[1]; break;
        case 6: return acc;
      } }
      return run(0, [x, y]); })(5, 9)`;
    const { source } = await open(script);
    assert.match(source, /const f9 = /);
    assert.equal(String(runInNewContext(source)), String(runInNewContext(script)), source);
  });
