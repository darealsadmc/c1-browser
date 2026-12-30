// Functions that a handler makes with its own variables and hands to a function of the language, as in
// `x.filter((one) => one > y)`: what they do depends on the list, so the call has to stay in the code with all of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { peeled } from '../src/peel.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 1: what a handler does with two registers, 2: both as one text, 3: the end. The first register holds a list, the two
// behind it hold numbers.
const CODE = [1, 3, 0, 1, 1, 4, 0, 2, 2, 5, 3, 4, 1, 6, 0, 2, 2, 5, 5, 6, 3, 5];
const KINDS = {
  switch: (body, own) => `(function (a, b, d) {
  const c = [${CODE}], r = [a, b, d]; let p = 0; const plus = (n) => n + 1; ${own}
  for (;;) switch (c[p++]) {
    case 1: { const t = c[p++], x = r[c[p++]], y = r[c[p++]]; ${body} break; }
    case 2: { const t = c[p++], x = r[c[p++]], y = r[c[p++]]; r[t] = String(x) + '|' + String(y); break; }
    case 3: return r[c[p++]];
  }
})`,
  handlers: (body, own) => `(function (a, b, d) {
  const c = [${CODE}], r = [a, b, d]; let p = 0, out; const plus = (n) => n + 1; ${own}
  const H = [, function () { const t = c[p++], x = r[c[p++]], y = r[c[p++]]; ${body} },
    function () { const t = c[p++], x = r[c[p++]], y = r[c[p++]]; r[t] = String(x) + '|' + String(y); },
    function () { out = r[c[p++]]; }];
  while (out === undefined) H[c[p++]]();
  return out;
})`,
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[40, 3, 9, 9, 21, 2], 9, 20],
  [[8], 7, 9],
];
const show = (inputs) => inputs.map((v) => JSON.stringify(v)).join(', ');
const answer = (source, inputs) => vm.runInNewContext(`${source}(${show(inputs)})`);
// The program with other values for what it was given: these are the recorded ones, which are all different.
function runs(made, inputs, lifted) {
  const numbers = INPUTS[0].slice(1);
  const params = made.params.map((p) => {
    const n = numbers.indexOf(p.value);
    if (n >= 0) return { ...p, value: inputs[n + 1] };
    return p;
  });
  const { lines, call } = peeled({ ...made, params }, lifted.globals);
  // The objects of the recording are o1, o2, … The list is one of them, and another one can hold all three.
  const objects = [...new Set(lines.join('\n').match(/\bo\d+\b/g))].join(', ');
  const swap = `{
    const all = [${objects}], [old, now] = [${JSON.stringify(INPUTS[0])}, ${JSON.stringify(inputs)}];
    const list = all.find((o) => o.length === 4 && o.every((v, n) => v === old[0][n]));
    const holder = all.find((o) => o !== list && o[0] === list);
    for (const n of [1, 2]) if (holder?.[n] === old[n]) holder[n] = now[n];
    list.splice(0, list.length, ...now[0]);
  }`;
  return vm.runInNewContext(`${lines.join('\n')}\n${swap}\n${call}`);
}
async function read(source) {
  const [records] = await traceOf(`${source}(${show(INPUTS[0])})`);
  const choice = await chooseVm(records, resultOf);
  if (!choice.chosen) return { state: 'none' };
  const { lifted, explained } = choice.chosen;
  return { state: readingOf(choice).state, lifted, made: decompile(lifted, explained) };
}

const RIGHT = {
  'a value': 'r[t] = x.filter((one) => one > y);',
  'a value and a function of its own': 'r[t] = x.map((one, n) => plus(one) * y + n);',
  'two values': 'const k = y * 2; r[t] = x.filter((one) => one > y && one < k);',
  'some and every': 'r[t] = x.some((one) => one > y) + "," + x.every(function (one) { return one > y; });',
  'find and its kin': 'r[t] = x.find((one) => one > y) + "," + x.findIndex((one) => one > y);',
  'reduce with a beginning': 'r[t] = x.reduce((sum, one) => sum + one * y, 0);',
  'reduce without one': 'r[t] = x.reduce((sum, one) => (sum * y + one) % 1000);',
  sort: 'r[t] = x.map((one) => one + y).sort((a, b) => (a % y) - (b % y) || a - b);',
  'a variable that it changes': 'let sum = 1; x.forEach((one) => { sum += one * y; }); r[t] = sum;',
  'two variables that it changes':
    'let sum = 0, times = 0; x.forEach((one) => { if (one > y) { sum += one; times++; } }); r[t] = sum + "," + times;',
  'a variable that is in a short form':
    'let k = 0; r[t] = x.map((one) => { k += one; return JSON.stringify({ k, y }); });',
  'the name of the object that holds it': 'let box = 0; x.forEach((one) => { box = box * 3 + one; }); r[t] = box;',
  'a function inside of the function': 'r[t] = x.map((one) => x.filter((two) => two > one + y).length);',
  'a name that it has for itself': 'r[t] = x.map((one) => { const y = one * 2; return y; }).concat(y);',
  'each round of a loop':
    'const all = []; for (let i = 0; i < 2; i++) all.push(x.map((one) => one * i + y)); r[t] = all;',
};
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, body] of Object.entries(RIGHT))
    test(`${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const { made, lifted, state } = await read(source);
      assert.ok(made, 'no program was found');
      for (const inputs of INPUTS) assert.equal(runs(made, inputs, lifted), answer(source, inputs), made.code);
      assert.match(state, /^(checked|fits)$/, made.code);
    });

// Here the function does more than its text and its values say, or something else happens to its variables. The program
// may stop there, but it may not give anything else.
const REST = {
  'it reads the program': ['r[t] = x.map((one) => one + c[p - 1]);'],
  'it moves the position': ['x.forEach(() => { p++; }); p -= x.length; r[t] = y;'],
  'it writes a register': ['x.forEach((one, n) => { if (n < 1) r[2] = one; }); r[t] = y;'],
  'it reads a register': ['r[t] = x.map((one) => one + r[2]);'],
  'its variable changes before the call': ['let k = y; const f = (one) => one * k; k += 1; r[t] = x.map(f);'],
  'its variable gets its value later': ['var f = (one) => one * k; var k = y; r[t] = x.map(f);'],
  'another function changes its variable': [
    'let k = 1; const more = () => { k++; }; r[t] = x.map((one) => { more(); return one * k + y; });',
  ],
  'another argument changes its variable': ['let k = 1; r[t] = x.reduce((sum, one) => sum + one * k, (k = y));'],
  'a method of the script has such a name': [
    'let k = y; const own = { map(f) { keep = f; return 0; } }; own.map((one) => one * k); k++; r[t] = x.map(keep);',
    'let keep;',
  ],
  'a function inside of it is kept': [
    'let k = 0; const all = []; x.forEach((one) => { all.push(() => one * k); k += y; }); r[t] = all.map((f) => f());',
  ],
  arguments: ['r[t] = (function (u, w) { return x.map((one) => one * u + w + arguments.length); })(y, 3);'],
  'values for missing arguments': ['r[t] = ((u, w = u + 1) => x.map((one) => one * u - w))(y);'],
  this: ['r[t] = (function (u, w) { return x.map((one) => one * u + w + this.k); }).call({ k: y }, 2, 3);'],
};
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, [body, own = '']] of Object.entries(REST))
    test(`${kind}, never wrong: ${name}`, { skip }, async () => {
      const source = scriptOf(body, own);
      const { made, lifted, state } = await read(source);
      if (!made || !/^(checked|fits)$/.test(state)) return;
      for (const inputs of INPUTS) {
        let gave;
        try {
          gave = runs(made, inputs, lifted);
        } catch (e) {
          if (e.isStop || /stopped/.test(e.message)) continue;
          throw e;
        }
        assert.equal(gave, answer(source, inputs), made.code);
      }
    });
