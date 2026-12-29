// Handlers that make objects with a constructor of the interpreter, and functions. A program holds what was written
// into them. What they inherit is code of the interpreter: a program that needs it stops instead of giving something.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { interpreterIn } from '../src/program-heading.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const script = (handler, x) => `(function (x) {
  function Box(v) { this.v = v; this.w = 1; }
  Box.prototype.k = 5;
  function Two(v) { this.v = 1; return { v }; }
  const c = [1, 3, 2, 3, 6, 2, 1, 4, 3, 2, 4], regs = [0, 0], map = new Map();
  let p = 0, h = 7, n = 0;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: ${handler}; break;
    case 3: n++; h = h * 3 | 0; if (n < 4) p = c[p] < 5 ? 2 : 6; else p++; break;
    case 4: return h;
  }
})(${JSON.stringify(x)})`;
const run = (source) => (0, eval)(source); // Our own code, see above
const INPUTS = [9, 1, 0, -5, 70000, 9.5, null, '9', 'k'];

async function decompiled(handler, seen) {
  const choice = await chooseVm((await traceOf(script(handler, seen)))[0], resultOf);
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const stop = (why) => {
    throw new Error(`stopped: ${why}`);
  };
  const vm = new Function('stopped', `return ${code}`)(stop);
  const given = (x) =>
    params.map(({ value }) => (value === seen ? x : value?.collection === 'Map' ? new Map() : value));
  return { state: readingOf(choice).state, code, gives: (x) => vm(...given(x)) };
}

const HELD = {
  'an object of a constructor': 'const b = new Box(x); h = h * 3 + b.v * b.w | 0',
  'one that is kept': 'if (!regs[1]) regs[1] = new Box(x); regs[1].v += 1; h = h * 3 + regs[1].v | 0',
  'a constructor that gives another object': 'const b = new Two(x); h = h * 3 + b.v | 0',
  'a function as a key': 'const f = () => 1; map.set(f, new Box(x)); regs[0] = f; h = h * 3 + map.get(regs[0]).v | 0',
  'a function that is called': 'const add = (q) => q + x; h = h * 3 + add(2) | 0',
};
for (const [name, handler] of Object.entries(HELD))
  test(`what a handler makes is written down: ${name}`, { skip }, async () => {
    const { state, code, gives } = await decompiled(handler, 9);
    assert.equal(state, 'checked', code);
    for (const x of INPUTS) assert.equal(gives(x), run(script(handler, x)), `${x}\n${code}`);
  });

const INHERITED = {
  'a value': 'const b = new Box(x); h = h * 3 + b.v + b.k | 0',
  'a question for a key': "const b = new Box(x); h = h * 3 + ('k' in b ? x : 4) | 0",
  'a text of a function': 'const f = () => 1; h = h * 3 + String(f).length * x | 0',
  'a function that a built-in calls': 'const less = (a, b) => a - b; h = h * 3 + [3, 1, x].sort(less)[1] | 0',
};
for (const [name, handler] of Object.entries(INHERITED))
  test(`what is code of the interpreter stops the program: ${name}`, { skip }, async () => {
    const { state, code, gives } = await decompiled(handler, 9);
    assert.equal(state, 'open', code);
    for (const x of INPUTS) assert.throws(() => gives(x), /stopped: needs code of the interpreter/, code);
  });

test('a key that comes in can name something inherited', { skip }, async () => {
  const handler = 'if (!regs[1]) regs[1] = new Box(3); else h = h * 3 + (regs[1][x] ?? 0) | 0';
  const { code, gives } = await decompiled(handler, 'v');
  for (const x of ['v', 'w']) assert.equal(gives(x), run(script(handler, x)), code);
  assert.throws(() => gives('k'), /stopped/, code);
});

test('the interpreter is named only where something needs it', () => {
  assert.deepEqual(interpreterIn([{ text: '  t = {};' }]), []);
  assert.equal(interpreterIn([{ text: '  t = { __proto__: INTERPRETER };' }]).length, 2);
});
