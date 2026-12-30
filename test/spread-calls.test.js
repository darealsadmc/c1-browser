// `f(...list)` gives what is in the list, and `f(list)` the list. An instruction that calls a function has the first
// form in most interpreters that compile JavaScript.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 0: a number, 1: the input, 2: a new list, 3: an entry behind the end of a list, 4: the case, 5: end, 6: xor
const script = (body, code, before = '') => `(function (a) {
  const c = [${code}], s = []; let p = 0; ${before}
  for (;;) switch (c[p++]) {
    case 0: s.push(c[p++]); break;
    case 1: s.push(a); break;
    case 2: s.push([]); break;
    case 3: { const v = s.pop(); s[s.length - 1].push(v); break; }
    case 4: { ${body} break; }
    case 5: return s.pop();
    case 6: s.push(s.pop() ^ s.pop()); break;
  }
})`;
// The case is called with [input, 7, 11], then with [5, input], and both results are put together.
const TWICE = [2, 1, 3, 0, 7, 3, 0, 11, 3, 4, 2, 0, 5, 3, 1, 3, 4, 6, 5];
const ADDS = 'function add(a, b, c = 1) { return (a * 3 + b | 0) * 3 + c | 0; }';
const FORMS = {
  'a function of the script': [`const l = s.pop(); s.push(add(...l));`, ADDS],
  'one more argument before the list': [`const l = s.pop(); s.push(add(l.length, ...l));`, ADDS],
  'a method that is looked up': [`const l = s.pop(), o = { add }; s.push(o['a' + 'dd'](...l));`, ADDS],
  'Math.max': [`const l = s.pop(); s.push(Math.max(...l));`],
  'String.fromCharCode': [`const l = s.pop(); s.push(String.fromCharCode(...l).length + l[0]);`],
  'push, and the length behind it': [`const l = s.pop(), m = [1]; m.push(...l); s.push(m.length * 100 + m[1]);`],
  'push that gives the length': [`const l = s.pop(), m = [1]; s.push(m.push(...l) * 100 + m[2]);`],
  unshift: [`const l = s.pop(), m = [1]; m.unshift(...l); s.push(m.length * 100 + m[0]);`],
  splice: [`const l = s.pop(), m = [1, 2, 3]; m.splice(1, 1, ...l); s.push(m.length * 100 + m[1]);`],
  'one more argument behind the list': [`const l = s.pop(); s.push(add(...l, 4));`, ADDS],
  'arguments on both sides of the list': [`const l = s.pop(); s.push(add(l.length, ...l, 4));`, ADDS],
  'two lists': [`const l = s.pop(), m = [l.length, 8]; s.push(add(...l, ...m));`, ADDS],
  'a list that is empty': [`const l = s.pop(), m = []; s.push(add(...m) + add(l[0], ...m) + add(...m, l[1]));`, ADDS],
  'a list that is written after the call': [
    `const l = s.pop(), n = Math.max(...l); l[0] = 1000; s.push(n - l[0] + l.length);`,
  ],
  'a list that grows after the call': [
    `const l = s.pop(), t = String.fromCharCode(...l); l.push(66); s.push(t.length * 10 + l.length);`,
  ],
  'a method that asks for this': [
    `const l = s.pop(); o.k = 3; s.push(o.add(...l));`,
    'const o = { k: 0, add(a, b) { return a * this.k + b | 0; } };',
  ],
  'a built-in method that asks for this': [`const l = s.pop(), m = [l.length]; s.push(m.concat(...l).join('') | 0);`],
  'new and a built-in function': [`const l = s.pop(), m = new Array(...l, 4); s.push(m[0] * 10 + m.length);`],
  'new and a function of the script': [
    `const l = s.pop(); s.push(new Pair(...l).sum);`,
    'function Pair(a, b) { this.sum = a * 3 + b | 0; }',
  ],
};
// V8 takes a list that has something in front of it apart with a loop, which is not read as one step yet. #434
const LOOPS = new Set(['arguments on both sides of the list', 'two lists']);
const OTHERS = [0, 1, 2, 9, 77, 1000, -5, 123456];

for (const [name, [body, before]] of Object.entries(FORMS))
  test(`what is in a list is given: ${name}`, { skip, todo: LOOPS.has(name) }, async () => {
    const source = script(body, TWICE, before);
    const choice = await chooseVm((await traceOf(`${source}(41)`))[0], resultOf);
    const reading = readingOf(choice);
    assert.doesNotMatch(reading.state, /^(differs|wrong)$/, JSON.stringify(reading));
    assert.ok(choice.chosen, JSON.stringify(reading));
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    const stop = (why) => {
      throw new Error(`stops: ${why}`);
    };
    const program = vm.runInThisContext(`(function (stopped, unexplained) { return ${code}; })`)(stop, stop);
    const original = vm.runInThisContext(source);
    const given = (x) => params.map(({ value }) => (value === 41 ? x : value?.what === 'Array' ? [] : value));
    for (const x of OTHERS) assert.equal(program(...given(x)), original(x), code);
  });
