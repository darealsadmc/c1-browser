// A script with a VM and, beside it, a small reader that gives what the script gives in the end. The reader is right
// for its part and says nothing of the VM, so the place where the work happens is shown, although nobody could try it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// The VM: 1 push a number, 2 multiply, 3 add, 4 count down and go on, 5 ask the page, 6 end
const LARGE = `const C = [1, 1, 1, 31, 2, 1, 7, 3, 5, 4, 2, 6];
function large(n) {
  const s = [0]; let p = 0, on = true;
  const H = [, () => { s.push(C[p++]); }, () => { const b = s.pop(); s.push(Math.imul(s.pop(), b)); },
    () => { const b = s.pop(); s.push(s.pop() + b | 0); }, () => { const to = C[p++]; if (--n) p = to; },
    () => { s.push(s.pop() + ask() | 0); }, () => { on = false; }];
  while (on) H[C[p++]]();
  return s.pop();
}`;
// The reader: 0 a letter, 1 the last one again, 2 one that is one higher, 3 back as long as the text is short, 9 end
const SMALL = `const T = [0, 97, 1, 2, 0, 120, 3, 2, 9];
function small() {
  let p = 0, out = '', last = 0;
  for (;;) {
    switch (T[p++]) {
      case 0: last = T[p++]; out += String.fromCharCode(last); break;
      case 1: out += String.fromCharCode(last); break;
      case 2: out += String.fromCharCode(++last); break;
      case 3: { const to = T[p++]; if (out.length < 9) p = to; break; }
      default: return out;
    }
  }
}`;
const ASKS = 'const ask = () => Date.now() | 0;'; // Never the same twice
const chosenIn = async (source) => {
  const [records] = await traceOf(source);
  const choice = await chooseVm(records, resultOf);
  return { reading: readingOf(choice), chosen: choice.chosen };
};

const ORDERS = {
  'before the VM': 'const t = small(); large(9); t',
  'before the VM and after it': 'const t = small(); large(9); small()',
  'in a function that calls both': '(function () { const t = small(); large(9); return t; })()',
  'before two calls of the VM': 'const t = small(); large(4); large(5); t',
};
for (const [when, calls] of Object.entries(ORDERS))
  test(`the reader of a text that runs ${when} does not stand for the script`, { skip }, async () => {
    const { reading, chosen } = await chosenIn(`${ASKS} ${LARGE} ${SMALL} ${calls}`);
    assert.equal(chosen?.dispatch.kind, 'table', JSON.stringify(reading));
    assert.equal(reading.state, 'open');
  });
