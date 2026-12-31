// VMs that talk to their page through its variables: they read their input from one and write their result to one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { tryNewInputs } from '../src/trial.js';
import { skip } from './hook.js';

const readingFor = async (script) => {
  const [records] = await traceOf(script);
  return readingOf(await chooseVm(records, resultOf));
};
const [PUSH, READ, WRITE, ADD, MUL, IF, END] = [1, 2, 3, 4, 5, 6, 7];
const NAMES = ['input', 'answer', 'other', 'config', 'a'];
const FIELD = 8; // Of an object
// answer = input * 31 + 7
const PROGRAM = [READ, 0, PUSH, 31, MUL, PUSH, 7, ADD, WRITE, 1, END];
// `get` and `set` are how the handlers find a variable of the page by its name, `args` what the interpreter is given.
const vm = (program, { get = 'globalThis[name]', set = 'globalThis[name] = v', more = '', end = '', args = '' } = {}) =>
  `(function (${args}) {
  const C = ${JSON.stringify(program)}, W = ${JSON.stringify(NAMES)}, S = [];
  let p = 0, on = true;
  const H = [,
    () => { S.push(C[p++]); },
    () => { const name = W[C[p++]]; S.push(${get}); },
    () => { const name = W[C[p++]], v = S.pop(); ${set}; },
    () => { const b = S.pop(); S.push(S.pop() + b | 0); },
    () => { const b = S.pop(); S.push(Math.imul(S.pop(), b)); },
    () => { const to = C[p++]; if (S.pop() > 100) p = to; },
    () => { on = false; },
    () => { const name = W[C[p++]]; S.push(S.pop()[name]); },
  ];
  ${more}
  while (on) H[C[p++]]();
  ${end}
})`;
const TWICE = [READ, 0, WRITE, 1, READ, 0, PUSH, 31, MUL, WRITE, 1, END];
const BACK = [...[READ, 0, PUSH, 3, MUL, WRITE, 0], ...PROGRAM]; // It changes its input first
const MORE = [PUSH, 31, MUL, PUSH, 7, ADD, PUSH, 9, MUL, WRITE, 1, END];
const FROM_OBJECT = [READ, 3, FIELD, 4, ...MORE];

const CHECKED = {
  'read and written by its name': `var input = 5; ${vm(PROGRAM)}(); answer`,
  'the page holds itself, and the program reads it there': `var window = globalThis; window.input = 5;
    ${vm(PROGRAM, { get: 'window.window[name]', set: 'window.window[name] = v' })}(); window.answer`,
  'in an object that the interpreter is given': `var input = 5;
    ${vm(PROGRAM, { args: 'w', get: 'w[name]', set: 'w[name] = v' })}(globalThis); answer`,
  'the page is called window': `var window = globalThis; window.input = 5;
    ${vm(PROGRAM, { get: 'window[name]', set: 'window[name] = v' })}(); window.answer`,
  'the handler names the variable itself': `var input = JSON.parse('5');
    ${vm(PROGRAM, { get: 'input' })}(); answer`,
  'a result that is written twice': `var input = 5; ${vm(TWICE)}(); answer`,
  'a variable that the program itself changes': `var input = 5; ${vm(BACK)}(); answer + input`,
  'a field of an object of the page': `var config = { a: 5, b: 6 }; ${vm(FROM_OBJECT)}(); answer`,
  'it gives something back as well': `var input = 5;
    ${vm(PROGRAM, { end: 'return globalThis.answer ^ 1;' })}() + answer`,
  // `most` belongs to the interpreter: with a small one it stops in the middle, and the program knows nothing of that.
  'the interpreter is told how long it may run': `var input = 5; (function () {
    ${vm(PROGRAM, { args: 'most' }).replace('while (on)', 'while (on && most-- > 0)')}(2000); })(); answer`,
  'the interpreter runs in a try': `var input = 5; (function () { try {
    ${vm(PROGRAM, { args: 'most' }).replace('while (on)', 'while (on && most-- > 0)')}(2000); } catch (e) { answer = 0; } })(); answer`,
  'the handler writes the result by its name': `var input = JSON.parse('5'), answer;
    ${vm(PROGRAM, { get: 'input', set: 'answer = v' })}(); answer`,
  'the same, and it reads by a name that is worked out': `var input = 5; ${vm(PROGRAM, { set: 'answer = v' })}(); answer`,
  'the variable was never declared': `${vm(PROGRAM, { args: 'q', get: 'q', set: 'answer = v' })}(5); answer`,
  'it is written by its name and given back': `${vm(PROGRAM, { args: 'q', get: 'q', set: 'answer = v', end: 'return answer;' })}(5)`,
  'a result that the interpreter gives back by its other name': `var input = 5;
    ${vm(PROGRAM, { end: 'return answer ^ 1;' })}() + answer`,
  'written by its name, and given back by the one that is worked out': `var input = 5;
    ${vm(PROGRAM, { set: 'answer = v', end: 'return globalThis[W[1]] ^ 1;' })}() + answer`,
  'written under both names': `var input = 5, answer = 0;
    ${vm(TWICE, { set: 'globalThis[name] = v; answer = answer + 1', end: 'return globalThis.answer;' })}()`,
  'read by its name after the program changed it by the other': `var input = 5;
    ${vm(BACK, { get: "name === 'input' ? input : globalThis[name]" })}(); answer + input`,
  'an argument and a variable': `var input = 5;
    ${vm([READ, 0, READ, 2, MUL, ...MORE], { args: 'x', get: "name === 'other' ? x : globalThis[name]" })}(9); answer`,
};
for (const [name, script] of Object.entries(CHECKED))
  test(`checked with other values: ${name}`, { skip }, async () => {
    const { state, why } = await readingFor(script);
    assert.equal(state, 'checked', why.join('; '));
    // The script ends with the variable that its VM wrote, so that is what it gave.
    if (/; (window\.)?answer$/.test(script)) assert.doesNotMatch(why.join('; '), /gave (nothing back|something else)/);
  });

// The interpreter keeps what is its own in the page as well: a key, a table of texts, a counter. The script sets these,
// so with others it would be another VM. `key` is how it gets its key.
const ownInPage = (
  key,
) => `var KEY = ${key}, B = { 1: 'S.push(x)', 2: 'S.push(C[p++] ^ KEY)', 3: 'S.push(Math.imul(S.pop(), S.pop()))',
    4: 'S.push(S.pop() + S.pop() | 0)', 5: 'out = S.pop()' };
  var C = [1, 2, 31 ^ 90, 3, 2, 7 ^ 90, 4, 2, 3 ^ 90, 3, 2, 9 ^ 90, 4, 5], S = [], p = 0, out, rounds = 100;
  function go(x) { while (out === undefined && rounds--) eval(B[C[p++]]); return out; }
  go(5)`;
test('what the script sets for its interpreter is no input', { skip }, async () => {
  const { state, why } = await readingFor(ownInPage('90'));
  assert.equal(state, 'checked', why.join('; '));
});
test('what the interpreter gets from elsewhere is one', { skip }, async () => {
  const [records] = await traceOf(ownInPage("JSON.parse('90')"));
  const { chosen } = await chooseVm(records, resultOf);
  assert.ok(decompile(chosen.lifted, chosen.explained).params.some(({ value }) => value === 90));
  assert.doesNotMatch(JSON.stringify(chosen.trial.unchanged), /KEY/); // It was changed
  assert.ok(chosen.trial.isEnough);
});

// Here a changed variable does not reach the program, or nothing tells what it does. That has to be said.
const NOT_CHECKED = {
  'the script calculates on with what was written by its name': `${vm(PROGRAM, { args: 'q', get: 'q', set: 'answer = v' })}(5); answer * 2 + 1`,
  'two variables are written by their names': `var one = 0, two = 0;
    ${vm(TWICE, { args: 'q', get: 'q', set: 'two = one; one = v' })}(5); one + two`,
  'the script makes the value itself before the loop': `var input = 5;
    ${vm(PROGRAM, { more: 'input = 7;' })}(); answer`,
  'the script makes the value itself, under the other name': `var input = 5;
    ${vm(PROGRAM, { more: 'globalThis.input = 7;', get: 'input' })}(); answer`,
  'the variable is no field of the page': `let input = 5; ${vm(PROGRAM, { get: 'input' })}(); answer`,
  // The recording went one way through the try, and with another input the constant is another one.
  'a try before the loop picks a constant': `var input = 5; ${vm([READ, 0, READ, 2, MUL, ...MORE], {
    more: 'let k = 7; try { if (input > 5) throw 1; k = 9; } catch (e) { k = 8; }',
    get: "name === 'other' ? k : globalThis[name]",
  })}(); answer`,
  'the result goes to a variable of the script': `var input = 5, last = (function () { let out;
    ${vm(PROGRAM, { set: 'globalThis.seen = 1; out = v' })}(); return out; })(); last`,
};
for (const [name, script] of Object.entries(NOT_CHECKED))
  test(`not checked: ${name}`, { skip }, async () => {
    const { state, why } = await readingFor(script);
    assert.match(state, /^(fits|fixed|assumed|open|differs|none)$/, why.join('; '));
  });

// The other way reads a variable that the recording does not have.
test('a variable that is only read on another way stops the program there', { skip }, async () => {
  const program = [READ, 0, IF, 13, READ, 0, PUSH, 31, MUL, WRITE, 1, END, 0, READ, 2, WRITE, 1, END];
  const { state, why, trial } = await readingFor(`var input = 5, other = 77; ${vm(program)}(); answer`);
  assert.equal(state, 'checked', why.join('; '));
  assert.ok(trial.left > 0, 'large inputs leave the recorded way');
});

// As a wrong lift would have it. Each is right for the recorded input, and wrong in what it leaves in the page.
const FAULTS = {
  'another number': [/\+ 7 \| 0/, '+ (mem.input === 5 ? 7 : 8) | 0'],
  'nothing is written': [/^( *)(mem\.answer = .*)$/m, '$1if (mem.input === 5) $2'],
  'something is written beside it': [/^( *)(mem\.answer = .*)$/m, '$1$2 if (mem.input !== 5) mem.other = 1;'],
  'the input is written over': [/^( *)(mem\.answer = .*)$/m, '$1$2 if (mem.input !== 5) mem.input = 5;'],
};
for (const [name, [from, to]] of Object.entries(FAULTS))
  test(`a wrong program is refuted by the page: ${name}`, { skip }, async () => {
    const [records] = await traceOf(CHECKED['read and written by its name']);
    const { lifted, explained } = (await chooseVm(records, resultOf)).chosen;
    const made = decompile(lifted, explained);
    const wrong = { ...made, code: made.code.replace(from, to) };
    assert.notEqual(wrong.code, made.code, made.code);
    const trial = await tryNewInputs(records, lifted, wrong, resultOf);
    assert.ok(trial.differs, JSON.stringify(trial));
    assert.equal(trial.isEnough, false);
    assert.match(trial.differs.script, /in the variable/);
  });
