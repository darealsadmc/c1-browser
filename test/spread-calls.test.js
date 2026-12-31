// `f(...list)` gives what is in the list, and `f(list)` the list. An instruction that calls a function has the first
// form in most interpreters that compile JavaScript.
import { test } from 'node:test';
import { skip } from './hook.js';
import { answersOthers } from './one-case.js';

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
  'call() with a list': [`const l = s.pop(); s.push(add.call(null, ...l));`, ADDS],
  'call() with an argument before the list': [`const l = s.pop(); s.push(add.call(null, l.length, ...l));`, ADDS],
  'call() with a list that begins with this': [
    `const l = s.pop(), o = { by: 3 }; s.push(less.call(...[o, l[0]]));`,
    'function less(v) { return v - this.by | 0; }',
  ],
  'a bound function': [`const l = s.pop(); s.push(add.bind(null, 7)(...l));`, ADDS],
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

for (const [name, [body, before]] of Object.entries(FORMS))
  test(`what is in a list is given: ${name}`, { skip }, () => answersOthers(body, before));
