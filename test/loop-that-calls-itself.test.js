// The loop of an interpreter can be a function that calls itself. Its first instruction has a number of the code for an
// address, `p = 0`, so only the ones behind it say where the position lies. It is one program all the same.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 0 set, 1 multiply, 2 add, 3 xor, 4 one less, 5 go there while it is more than 0, 6 end, 7 run what stands there
const BODIES = [
  'R[a] = b;',
  'R[a] = Math.imul(R[a], R[b] | 1);',
  'R[a] = R[a] + R[b] | 0;',
  'R[a] = R[a] ^ R[b];',
  'R[a] = R[a] - 1;',
  'if (R[a] > 0) p = b;',
  'out = R[a];',
  '{ const q = p; p = b; R[a] = go(); out = undefined; p = q; }',
];
const PLAIN = [0, 2, 1, 1, 1, 0, 2, 2, 1, 3, 2, 0, 4, 0, 0, 5, 0, 3, 6, 2, 0];
const READ = 'const a = c[p++], b = c[p++];';
// What picks a handler: [in front of the loop, in the loop]
const KINDS = {
  'a list of functions': [`const H = [${BODIES.map((b) => `() => { ${READ} ${b} }`)}];`, 'H[c[p++]]();'],
  'a switch': [
    '',
    `const op = c[p++]; ${READ} switch (op) { ${BODIES.map((b, n) => `case ${n}: ${b} break;`).join(' ')} }`,
  ],
  questions: ['', `const op = c[p++]; ${READ} ${BODIES.map((b, n) => `if (op === ${n}) { ${b} }`).join(' else ')}`],
};
const LOOPS = {
  'and gives what that gives': (s) => `const go = () => { ${s} return out === undefined ? go() : out; };`,
  'and asks for the end first': (s) => `const go = () => { if (out !== undefined) return out; ${s} return go(); };`,
  'and goes on behind that': (s) => `const go = () => { ${s} if (out === undefined) { go(); } return out; };`,
  'by its own name': (s) => `function go() { ${s} return out === undefined ? go() : out; }`,
  'through another function': (s) =>
    `const step = () => { ${s} return go(); }; const go = () => (out === undefined ? step() : out);`,
};
const alone = (code, before, loop) =>
  `function f(x, y) { const c = [${code}], R = [x, y, 0]; let p = 0, out; ${before} ${loop} return go(); }`;
// The same interpreter made twice, each with variables of its own
const several = (code, before, loop) =>
  `const make = (c) => { let R, p, out; ${before} ${loop} return (x, y) => { R = [x, y, 0]; p = 0; out = undefined; return go(); }; };
   const first = make([0, 2, 7, 2, 2, 0, 6, 2, 0]), second = make([${code}]);
   function f(x, y) { const is = second(x, y); first(x, y); return is; }`;

async function read(source) {
  const choice = await chooseVm((await traceOf(`${source}\nf(4, 5);`))[0], resultOf);
  const { chosen } = choice;
  return { reading: readingOf(choice), code: chosen ? decompile(chosen.lifted, chosen.explained).code : '' };
}
const INPUTS = [[4, 5], [1, 1], [2, -7], [6, 0], [3, 1e9], [0, 3]]; // prettier-ignore
const isSame = (source, code) => {
  const own = vm.runInNewContext(`${source} f`);
  const program = vm.runInNewContext(`(stopped) => ${code}`)((why) => assert.fail(why));
  // Its registers are parameters, or the list that holds them is one.
  const given = (x, y) => (/^function vm\(mem\b/.test(code) ? [[x, y, 0]] : [x, y]);
  for (const [x, y] of INPUTS) assert.equal(program(...given(x, y)), own(x, y), code);
};
for (const [how, loop] of Object.entries(LOOPS))
  for (const [kind, [before, step]] of Object.entries(KINDS))
    for (const [where, all] of Object.entries({ alone, several }))
      test(`a loop that calls itself ${how}, ${kind}, ${where}`, { skip }, async () => {
        const source = all(PLAIN, before, loop(step));
        const { reading, code } = await read(source);
        assert.match(reading.state, /^(checked|fits)$/, `${reading.why}\n${code}`);
        assert.doesNotMatch(code, /=> \{|function \(/, 'It is one function');
        isSame(source, code);
      });

// An instruction starts the interpreter again at an address of its own. That it is the first one says nothing.
const AGAIN = {
  first: [7, 2, 9, 2, 2, 0, 6, 2, 0, 1, 1, 0, 2, 1, 0, 6, 1, 0],
  second: [2, 0, 1, 7, 2, 12, 2, 2, 0, 6, 2, 0, 1, 1, 0, 2, 1, 0, 6, 1, 0],
};
for (const [nth, program] of Object.entries(AGAIN))
  for (const [kind, [before, step]] of Object.entries(KINDS))
    test(`the ${nth} instruction runs a program of its own, ${kind}`, { skip }, async () => {
      const source = alone(program, before, LOOPS['and gives what that gives'](step));
      const { reading, code } = await read(source);
      if (/^(checked|fits|assumed)$/.test(reading.state)) isSame(source, code);
      else assert.equal(reading.state, 'open'); // #510 is about the loop: the other kinds do not read this yet
    });
