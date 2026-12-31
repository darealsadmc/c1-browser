// Functions that a handler makes with its own variables and hands to a function of the language, as in
// `x.filter((one) => one > y)`: what they do depends on the list, so the call has to stay in the code with all of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lift } from '../src/lift.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[40, 3, 9, 9, 21, 2], 9, 20],
  [[8], 7, 9],
];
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
  'functions that are made in a loop':
    'const all = []; for (let i = 0; i < 3; i++) all.push((one) => one * i + y); r[t] = all.map((f, n) => f(x[n % x.length]));',
  'each round of a loop':
    'const all = []; for (let i = 0; i < 2; i++) all.push(x.map((one) => one * i + y)); r[t] = all;',
};
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, body] of Object.entries(RIGHT))
    test(`${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const reading = await read(source, INPUTS[0]);
      assert.ok(reading.made, 'no program was found');
      for (const inputs of INPUTS)
        assert.equal(runs(reading, inputs, INPUTS[0]), answer(source, inputs), reading.made.code);
      assert.match(reading.state, /^(checked|fits)$/, reading.made.code);
    });

// Here the function does more than its text and its values say, or something else happens to its variables. The program
// may stop there, but it may not give anything else.
const REST = {
  'it reads the program': ['r[t] = x.map((one) => one + c[p - 1]);'],
  'it moves the position': ['x.forEach(() => { p++; }); p -= x.length; r[t] = y;'],
  'it writes a register': ['x.forEach((one, n) => { if (n < 1) r[2] = one; }); r[t] = y;'],
  'it would read a register for another input': ['r[t] = x.map((one) => (one > 35 ? r[2] : one) + y) + r[1];'],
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
      const reading = await read(source, INPUTS[0]);
      const { made, state } = reading;
      if (!made || !/^(checked|fits)$/.test(state)) return;
      for (const inputs of INPUTS) {
        let gave;
        try {
          gave = runs(reading, inputs, INPUTS[0]);
        } catch (e) {
          if (e.isStop || /stopped/.test(e.message)) continue;
          throw e;
        }
        assert.equal(gave, answer(source, inputs), made.code);
      }
    });

// Functions in front of the VM that only one of the inputs calls: V8 has other numbers for all behind them.
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, inputs] of Object.entries({ fewer: [9, 1], more: [1, 9] }))
    test(`${kind}: another input that calls ${name} functions before`, { skip }, async () => {
      const source = `((x, y, z) => { const a = () => 1, b = () => 2, c = () => 3; if (z > 5) { a(); b(); c(); }
        return ${scriptOf('r[t] = x.filter((one) => one > y);', '')}(x, y, z); })`;
      const [[first], [second]] = [
        await traceOf(`${source}([5, 12, 7, 30], 6, ${inputs[0]})`),
        await traceOf(`${source}([5, 12, 7, 30], 6, ${inputs[1]})`),
      ];
      const like = lift(first);
      assert.equal(like.makers.size, 1);
      assert.deepEqual([...lift(second, { like }).makers], [...like.makers]);
    });
