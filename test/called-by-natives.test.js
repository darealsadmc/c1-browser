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
async function check(script, { isWhole = true } = {}) {
  const { source, reading, score } = await open(script);
  if (isWhole) assert.equal(score.stepsExplained, score.steps, source);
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
        // Nobody follows what replace() gives. It may say that it does not know, and no other may.
        if (reading.state === 'open' && name === 'replace()') return assert.match(source, /stopped\("|unexplained\(\d/);
        assert.match(reading.state, /^(checked|assumed)$/, `${reading.why}\n${source}`);
        assert.equal(String(runInNewContext(source)), String(runInNewContext(script)), source);
      });
// Who calls it gives no list, or nobody saw how many came. `f` hands all of them on, or keeps them in registers.
const ALL = 'case 7: acc = acc + ((...all) => all.length)(...arguments) * 100; break;';
const LENGTH = 'case 7: acc = acc + arguments.length * 100; break;';
const KEPT = 'case 7: this.v = acc + regs.length * 100; break;';
const HOW_MANY = {
  'apply() without a list': ["f.apply(null) + ',' + f.apply(null, [x, y])", ALL, 'checked'],
  'apply() with null as the list': ["f.apply(null, null) + ',' + f.apply(null, [x, y])", ALL, 'checked'],
  'apply() with undefined in the list': ["f.apply(null) + ',' + f.apply(null, [undefined])", ALL, 'assumed'],
  'forEach() of an iterator': ['([x, y].values().forEach(f), x)', LENGTH, 'checked'],
  'Reflect.construct()': ["Reflect.construct(f, [x]).v + ',' + Reflect.construct(f, [y, 3]).v", KEPT, 'assumed'],
};
for (const [name, [calls, more, state]] of Object.entries(HOW_MANY))
  for (const mode of ['', "'use strict';"])
    test(`${name}: how many there are ${mode}`, options, async () => {
      const script = machine(calls, { mode, program: [3, 4, 5, 7, 6], more });
      const { source, reading } = await open(script);
      assert.equal(reading.state, state, `${reading.why}\n${source}`);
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
// A function of the program hands on what it was called with, whatever that is: the code may not say how much it was.
const HANDS_ON = {
  'apply()': 'f.apply(null, arguments)',
  'apply() with its own `this`': 'f.apply(this, arguments)',
  'Reflect.apply()': 'Reflect.apply(f, this, arguments)',
  'a spread call': 'f(...arguments)',
  'apply() with a copy': 'f.apply(null, [...arguments])',
  'apply() with all but the first': 'f.apply(null, [].slice.call(arguments, 1))',
  'apply() with one more': 'f.apply(null, [3, ...arguments])',
  'apply() with its registers': 'f.apply(this, regs)',
  'call() with its parameters': 'f.call(this, a, b)',
};
const EACH = (f) => `[0, 1, 2, 3, 4].map((n) => ${f}(...[7, 8, 9, 10].slice(0, n))).join()`;
for (const [name, how] of Object.entries(HANDS_ON))
  for (const mode of ['', "'use strict';"])
    for (const regs of ['[a, b]', '[...arguments]'])
      test(`${name} hands on what came, ${regs} ${mode}`, options, async () => {
        const more = `case 7: return ${how}; case 8: acc = acc + regs.length * 100; break;`;
        const program = [1, 8, 7, 0, 3, 8, 4, 5, 4, 6];
        const calls = "f(x, y) + ',' + f(x) + ',' + f(x, y, 3) + ',' + f()";
        const script = machine(calls, { mode, regs, program, more });
        const { source, reading } = await open(script);
        assert.match(reading.state, /^(checked|assumed)$/, `${reading.why}\n${source}`);
        assert.equal(String(runInNewContext(source)), String(runInNewContext(script)), source);
        const call = /return (\w+)\(.*;/g;
        const [, f] = [...source.matchAll(call)].at(-1); // The function that the program itself calls
        const other = source.replace(call, (all, one) => (one === f ? `return ${EACH(f)};` : all));
        const same = machine(EACH('f'), { mode, regs, program, more });
        assert.equal(String(runInNewContext(other)), String(runInNewContext(same)), other);
      });
// A parameter that changes is another name for an entry of `arguments`, except in strict code.
for (const mode of ['', "'use strict';"])
  test(`a parameter that was written, and arguments are handed on ${mode}`, options, async () => {
    const more = 'case 7: return f.apply(null, arguments); case 8: a = 4; break;';
    const script = machine("f(x, y) + ',' + f(x)", { mode, program: [1, 9, 8, 7, 0, 3, 4, 5, 4, 6], more });
    const { source, reading } = await open(script);
    // Nothing in the code says that the entry is the parameter, and then it has to say that it does not know.
    if (!mode) {
      assert.equal(reading.state, 'open', `${reading.why}\n${source}`);
      assert.match(source, /not known where this comes from/);
      return;
    }
    assert.match(reading.state, /^(checked|assumed)$/, `${reading.why}\n${source}`);
    assert.equal(String(runInNewContext(source)), String(runInNewContext(script)), source);
  });
// What was changed in between is handed on as it is then. Where the lift cannot say what that is, the code has to stop.
const CHANGES = {
  'an entry that is gone': 'delete arguments[0];',
  'an entry that is gone and came back': 'delete arguments[0]; arguments[0] = 4;',
  'an entry that was written': 'arguments[0] = 4;',
  'shift()': '[].shift.call(arguments);',
  'pop()': '[].pop.call(arguments);',
  'reverse()': '[].reverse.call(arguments);',
  'unshift()': '[].unshift.call(arguments, 4);',
  'push()': '[].push.call(arguments, 4);',
  'defineProperty()': 'Object.defineProperty(arguments, 0, { value: 4 });',
  'assign()': 'Object.assign(arguments, [4]);',
};
for (const [name, change] of Object.entries(CHANGES))
  for (const mode of ['', "'use strict';"])
    test(`${name}, and then arguments are handed on ${mode}`, options, async () => {
      const more = `case 7: return f.apply(null, arguments); case 8: ${change} break;`;
      const script = machine("f(x, y) + ',' + f(y, x)", { mode, program: [1, 9, 8, 7, 0, 3, 4, 5, 4, 6], more });
      const { source, reading } = await open(script);
      if (/^(checked|assumed)$/.test(reading.state))
        assert.equal(String(runInNewContext(source)), String(runInNewContext(script)), source);
      else assert.match(source, /stopped\("|unexplained\(\d/, source);
    });
// The code makes an object of its own there and loses the entries, so the trial has to refuse it.
for (const change of ['arguments.length = 1;', 'arguments.length = 0; arguments.length = 2;'])
  test(`${change} and then arguments are handed on: no wrong program`, options, async () => {
    const more = `case 7: return f.apply(null, arguments); case 8: ${change} break;`;
    const script = machine("f(x, y) + ',' + f(y, x)", { program: [1, 9, 8, 7, 0, 3, 4, 5, 4, 6], more });
    await assert.rejects(open(script), /it gives another result/);
  });
// What the program hands on has a name with a colon, or is of a class of the script.
const OBJECTS = {
  'a field with a colon': ["{ 'a:b': { k: y } }", "o['a:b']"],
  'a field that looks like what an object is': ["{ 'object:': { k: y } }", "o['object:']"],
  'an object of a class': ['new (class Own { constructor() { this.k = y; } })()', 'o'],
  'an object of a class under a name with a colon': ["{ 'Own:1': new (class Own { k = y; })() }", "o['Own:1']"],
};
for (const [name, [made, one]] of Object.entries(OBJECTS))
  for (const how of [`f.call(${one}, a, b)`, `f.apply(${one}, arguments)`])
    test(`${how.slice(0, 7)} on ${name}`, options, async () => {
      const more = `case 7: return ${how}; case 8: acc = acc + this.k; break;`;
      const program = [1, 8, 7, 0, 3, 8, 4, 8, 6];
      const script = machine("f(x, y) + ',' + f(x)", { program, more }).replace('const c =', `const o = ${made}, c =`);
      // Nothing checks the first step that makes a function within another one, whatever that hands on.
      await check(script, { isWhole: false });
    });
