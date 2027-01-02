// Programs that only the core reads right, see core/src/repairs.rs. Each one is run with the inputs of the recording
// and with others, and has to give what its VM gives.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { KINDS } from './one-instruction.js';
import { readInCore } from './read-in-core.js';

const skip = noHook || noCore;

const RECORDED = [[5, 12, 7, 30], 2, 11];
const SECOND = [[6, 12, 9, 31], 4, 13];
const OTHERS = [
  [[9, 1, 7, 2], 0, 11],
  [[5, 12, 7, 30], 1, 11],
  [[-3, 0, 2, 2], 5, 4],
  [[1, 2, 3, 4, 5, 6], 7, 3],
  [[8, 20], 3, 0],
];
// `does`: what an instruction does, `has`: what the interpreter has for it
const reads = (does, has, state) => {
  for (const [kind, make] of Object.entries(KINDS))
    test(`${does} in a VM with a ${kind}`, { skip }, async () => {
      const source = make(does, has);
      const found = await readInCore(source, RECORDED, SECOND);
      assert.match(found.state, state, found.why);
      for (const inputs of [RECORDED, ...OTHERS]) assert.equal(found.tried(inputs), 'right', found.code);
    });
};
const IS_RIGHT = /^checked$/;
const IS_LIKELY = /^(checked|fits)$/; // Most of the values that the trial gives leave it after a few instructions.

// #593: V8 hands over the list in one piece, so its entries are only read under the name of the new one.
const ALL = 'const sum = (...all) => all.length * 100 + all[0] + all[1];';
reads('r[t] = sum(3, ...x);', ALL, IS_RIGHT);
reads('r[t] = sum(...x);', ALL, IS_RIGHT);
reads('const own = [1, ...x]; r[t] = own[2] * y + own.length;', '', IS_RIGHT);

// #516: a list that the instruction made and put into another one
const AWAY = 'x[0] = mk(y); x[0].pop(); x[0].pop(); x[0].push(4); r[t] = x[0].join();';
const KEPT = 'const l = mk(y); const a = l.pop(), b = l.pop(); l.push(a, b); r[t] = l.join();';
const EACH = 'function mk(n) { const l = []; [1, 2, 3].forEach((i) => { if (i <= n) l.push(i * 2); }); return l; }';
reads(AWAY, EACH, IS_RIGHT);
reads(KEPT, EACH, IS_RIGHT);

// #602: a function of the interpreter that calls itself goes as deep as its input says.
const AGAIN = {
  'r[t] = f(y);': 'function f(n) { let s = 0; for (let i = 0; i < n; i++) s += i; return n > 0 ? s + f(n - 1) : s; }',
  'r[t] = f(y) * 2;': 'function f(n) { return n < 2 ? n : f(n - 1) + f(n - 2); }',
  'r[t] = f(y) * f(y + 1);': 'const f = (n) => (n > 0 ? n + f(n - 1) : 0);',
  'r[t] = f("ab" + y);': 'function f(s) { return s ? f(s.slice(1)) + s[0] : ""; }',
  'r[t] = f(y).join();': 'function f(n) { return n > 0 ? [...f(n - 1), n] : []; }',
  'r[t] = (y > 3 ? f : g)(y);':
    'function f(n) { return n > 0 ? n + f(n - 1) : 0; } function g(n) { return n > 0 ? n * g(n - 1) : 1; }',
};
for (const [does, has] of Object.entries(AGAIN)) reads(does, has, IS_RIGHT);

// #515: a loop inside of an instruction goes round as often as the input says, not as often as it did.
const LOOPS = {
  'let s = 0; for (let i = 0; i < x.length; i++) s += x[i]; r[t] = s;': IS_RIGHT,
  'let s = 0; for (let i = 0; i < y; i++) s += i * 3; r[t] = s;': IS_LIKELY,
  'let s = 0; for (let i = 0; i < x.length; i++) { if (x[i] % 2) continue; s += x[i]; } r[t] = s;': IS_RIGHT,
  'let s = 0; for (let i = 0; i < y; i++) for (let k = 0; k < x.length; k++) s += x[k] * i; r[t] = s;': IS_RIGHT,
  'let s = ""; for (let i = 0; i < y; i++) s += String.fromCharCode(97 + i); r[t] = s;': IS_LIKELY,
  'let n = y, s = 0; do { s += n; n -= 2; } while (n > 0); r[t] = s;': IS_RIGHT,
  'let s = 0; for (let i = x.length; i--; ) s = s * 3 + x[i]; r[t] = s;': IS_RIGHT,
  'for (let i = 0; i < x.length; i++) x[i] += y; r[t] = x.join();': IS_RIGHT,
};
for (const [does, state] of Object.entries(LOOPS)) reads(does, '', state);
reads('r[t] = f(y) + f(y + 1);', 'function f(n) { let s = 1; while (n > 0) { s *= 3; n--; } return s; }', IS_LIKELY);
const LOOP = 'function mk(n) { const l = []; for (let i = 0; i < n; i++) l.push(i + 5); return l; }';
reads(AWAY, LOOP, IS_RIGHT);
reads(KEPT, LOOP, IS_RIGHT);
// One that calls itself before it makes the list
const DEEP = `function mk(n) { if (n > 2) return mk(n - 1); ${LOOP.slice(LOOP.indexOf('const'))}`;
reads('const l = mk(y); l.pop(); l.pop(); l.push(9); r[t] = l.join();', DEEP, IS_LIKELY);
reads('const l = mk(y); l.pop(); l.pop(); r[t] = l.length + ":" + l.join();', DEEP, IS_LIKELY);
reads(AWAY, DEEP, IS_LIKELY);
reads(KEPT, DEEP, IS_LIKELY);
