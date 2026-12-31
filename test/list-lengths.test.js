// How long a list is after a function of the language, also one that got the list as an argument.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const CALLS = [
  ...['a.push(1)', 'a.pop()', 'a.shift()', 'a.unshift(1, 2)', 'a.splice(1, 1)', 'a.splice(1)', 'a.splice()'],
  ...['a.push(...b)', 'a.unshift(...b)', 'a.splice(...b)', 'a.splice(-1, 5, 1)', 'a.fill(0)', 'a.reverse()'],
  ...['[].push.apply(a, b)', '[].push.call(a, 1)', '[].pop.apply(a, [])', '[].pop.call(a)', '[].shift.apply(a)'],
  ...['[].shift.call(a)', '[].unshift.apply(a, b)', '[].unshift.call(a, 1)', '[].splice.apply(a, b)'],
  ...['[].splice.apply(a, [0, 1])', '[].splice.apply(a, [0, 1, 5, 6])', '[].splice.call(a, 0, 1, 2, 3)'],
  ...['Reflect.apply([].push, a, b)', 'Reflect.apply([].splice, a, b)', 'Reflect.apply([].shift, a, [])'],
  ...[
    'Object.assign(a, [1, 2, 3, 4, 5, 6, 7])',
    'Object.assign(a, { 9: 1 })',
    'Object.assign.apply(null, [a, { 9: 1 }])',
  ],
  ...['Object.defineProperty(a, 8, { value: 1 })', `Object.defineProperty(a, 'length', { value: 1 })`],
  ...['Object.defineProperties(a, { 8: { value: 1 } })', 'Reflect.set(a, 8, 1)', `Reflect.set(a, 'length', 1)`],
  ...['Reflect.defineProperty(a, 8, { value: 1 })', '[1].forEach([].push, a)', '[5, 6].forEach(a.push.bind(a))'],
  ...[`a['4'] = 1`, `a['8'] = 1`, `a['4'] = 1; a.pop()`, `a[String(b[2])] = 1`, `for (const k in b) a[k] = 1`],
  ...[`for (const k in [1, 2, 3, 4, 5, 6]) a[k] = k`, `a['08'] = 1`, `a['-1'] = 1`, `a['4294967295'] = 1`],
  ...['a.push.bind(a)(1)', 'a.push.bind(a, 1)()', 'a[pick](1)', 'a[8] = 1', 'a.length = 1', 'delete a[3]'],
];
// Behind these C1 has to know it, not only to say nothing wrong.
const IS_KNOWN = /^(a\.\w+\((?!\.)|a\['|a\[String|for |\[\]\.\w+\.(call|apply)|Reflect\.apply)/;

// How long C1 takes the list for in front of the last read of its length, and how long it is then
async function lengthsBehind(call) {
  const source = `(function (pick) { const a = [3, 1, 2, 10], b = [0, 1, 7]; let s = a.length; ${call}; return s + a.length; })('push');`;
  const [records] = await traceOf(source);
  let [list, known, answer] = [null, null, null];
  const shadow = new Shadow(records, {
    at: () => (known = list && shadow.lengthOf(list)),
    load(node, object, key) {
      if (key.v !== 'length') return;
      list ??= object.v;
      if (object.v === list) answer = [known, node.v];
    },
  });
  shadow.run(stepsOf(records));
  return answer;
}
for (const call of CALLS)
  test(`how long a list is behind ${call}`, { skip }, async () => {
    const [known, is] = await lengthsBehind(call);
    if (known !== undefined || IS_KNOWN.test(call)) assert.equal(known, is);
  });
