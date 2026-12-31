// Functions of a program that one run of the interpreter makes with the same code of its own, and the ways in which an
// interpreter calls them: with a list of arguments, with each of them, or through `apply` that it keeps in a variable.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 1: make the function at an address, 2: push an argument, 3: push a number, 4: call with n arguments, 5: subtract,
// 6: multiply, 7: add 1, 8: return, 9: push what the function was made with
const TAKE = 'const n = C[p++], a = []; for (let i = n - 1; i >= 0; i--) a[i] = s.pop();';
const FIRST =
  'const n = C[p++], a = [], f = s[s.length - 1 - n]; for (let i = n - 1; i >= 0; i--) a[i] = s.pop(); s.pop();';
const EACH = 'p++; const b = s.pop(), a = s.pop(), f = s.pop();';
const CALLS = {
  'f.apply()': `${TAKE} s.push(s.pop().apply(undefined, a));`,
  'f(...list)': `${TAKE} const f = s.pop(); s.push(f(...a));`,
  'Reflect.apply()': `${TAKE} s.push(Reflect.apply(s.pop(), undefined, a));`,
  'apply.call(f)': `${TAKE} s.push(apply.call(s.pop(), undefined, a));`,
  'apply.call(f) of a function below its arguments': `${FIRST} s.push(apply.call(f, undefined, a));`,
  'f.call()': `${EACH} s.push(f.call(undefined, a, b));`,
  'call.call(f)': `${EACH} s.push(call.call(f, undefined, a, b));`,
};
const INSIDE = 's.push(function () { return run(to, [].slice.call(arguments)); });';
const MAKES = {
  'in its handler': INSIDE,
  'by a function of the interpreter': 's.push(make(to));',
};
// f(a, b) = a * b + 1, g(a, b) = a - b
const ONE = [1, 21, 2, 0, 3, 3, 4, 2, 1, 21, 2, 1, 3, 4, 4, 2, 5, 8, 0, 0, 0, 2, 0, 2, 1, 6, 7, 8]; // f(x, 3) - f(y, 4)
const TWICE = [1, 30, 1, 37, 2, 0, 2, 1, 4, 2, 2, 1, 4, 2, 1, 30, 1, 37, 2, 1, 3, 1, 4, 2, 2, 0, 4, 2, 5, 8];
const TWO = [...TWICE, 2, 0, 2, 1, 6, 7, 8, 2, 0, 2, 1, 5, 8]; // f(g(x, y), y) - f(g(y, 1), x)
const script = (code, call, make = INSIDE) => `const apply = Function.prototype.apply, call = Function.prototype.call;
const C = [${code}];
function make(to) { return function () { return run(to, [].slice.call(arguments)); }; }
function run(p, args, own) {
  const s = []; let r;
  const H = [, function () { const to = C[p++]; ${make} }, function () { s.push(args[C[p++]]); },
    function () { s.push(C[p++]); }, function () { ${call} },
    function () { const b = s.pop(); s.push(s.pop() - b); }, function () { const b = s.pop(); s.push(s.pop() * b); },
    function () { s.push(s.pop() + 1); }, function () { r = [s.pop()]; }, function () { s.push(own); }];
  while (!r) H[C[p++]]();
  return r[0];
}
(function (x, y) { return run(0, [x, y]); })`;
const INPUTS = [[0, 0], [1, -4], [12, 9], [-7, 100], [2.5, 3]]; // prettier-ignore

const read = async (source) => {
  const [records] = await traceOf(`${source}(7, 5)`);
  const choice = await chooseVm(records, resultOf);
  const { chosen } = choice;
  const { code } = chosen ? decompile(chosen.lifted, chosen.explained) : { code: '' };
  return { reading: readingOf(choice), code };
};
const agrees = async (source) => {
  const { reading, code } = await read(source);
  assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
  const [program, own] = [vm.runInNewContext(`(${code})`), vm.runInNewContext(source)];
  for (const input of INPUTS) assert.equal(program(...input), own(...input), `${input}\n${code}`);
  return code;
};

for (const [how, call] of Object.entries(CALLS))
  for (const [where, make] of Object.entries(MAKES))
    test(`one function made twice ${where}, called with ${how}`, { skip }, async () => {
      const code = await agrees(script(ONE, call, make));
      assert.match(code, /return r0 \* r1 \+ 1;/);
    });

for (const how of ['f.apply()', 'apply.call(f)', 'f.call()'])
  test(`two functions of one run are two, called with ${how}`, { skip }, async () => {
    const code = await agrees(script(TWO, CALLS[how]));
    assert.match(code, /r0 \* r1 \+ 1/);
    assert.match(code, /r0 - r1/);
  });

test('a function that keeps another value each time is not called right without it', { skip }, async () => {
  // made(n) = (a, b) => n * a + 1, and the program: made(x)(3, 0) - made(y)(4, 0)
  const program = [2, 0, 1, 23, 3, 3, 3, 0, 4, 2, 2, 1, 1, 23, 3, 4, 3, 0, 4, 2, 5, 8, 0, 9, 2, 0, 6, 7, 8];
  const make = 'const n = s.pop(); s.push(function () { return run(to, [].slice.call(arguments), n); });';
  const source = script(program, CALLS['f.apply()'], make);
  const { reading, code: text } = await read(source);
  if (reading.state === 'checked') await agrees(source);
  else assert.match(reading.state, /open|none|assumed|fits|differs/, text);
});

test('a handler that puts the position to -1 and goes on in a loop is one, wherever it stands', { skip }, async () => {
  const source = script(TWO, CALLS['f.apply()']).replace(
    'r = [s.pop()];',
    'const v = s.pop(); p = -1; for (let i = 0; i < 2; i++) s.push(i); r = [v];',
  );
  assert.doesNotMatch(await agrees(source), /unexplained/);
});
