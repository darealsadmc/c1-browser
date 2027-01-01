// One small program in interpreters that pick their next instruction in many ways. Which steps it takes is known, and
// the core has to find exactly these in each of them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenTrace } from '../src/open-vm.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const options = { skip: noHook || noCore, timeout: 300_000 };

// r0 = (r0 + 7) * 31, eight times
const PROGRAM = [1, 0, 2, 7, 3, 2, 31, 4, 5, 0, 6, 0, 7];
const BODIES = {
  1: 'S.push(R[next()])',
  2: 'S.push(next())',
  3: 'S.push(S.pop() + S.pop() | 0)',
  4: 'S.push(Math.imul(S.pop(), S.pop()))',
  5: 'R[next()] = S.pop()',
  6: 'const to = next(); if (--n) p = to',
  7: 'out = R[0]',
};
const KEY = 'const key = (i) => (Math.imul(i ^ 91, 73244475) >>> 7) & 255;';
const HIDDEN = PROGRAM.map((n, i) => n ^ ((Math.imul(i ^ 91, 73244475) >>> 7) & 255));
const all = (write) => Object.entries(BODIES).map(([op, body]) => write(op, body));
const machine = (loop, setup = '', read = 'C[i]', program = PROGRAM) => `(function (x) {
  const C = ${JSON.stringify(program)}, S = [], R = [x]; let p = 0, n = 8, k = 0, out; ${setup}
  const at = (i) => ${read}, next = () => at(p++);
  ${loop}
  return out;
})(5)`;
const handlers = (key = (op) => op) =>
  `const H = { ${all((op, body) => `${key(op)}: () => { ${body} }`).join(', ')} };`;
const TABLE = 'while (out === undefined) H[next()]();';
const REMEMBERS = 'D[i] ??= C[i] ^ key(i)';
const FORMS = {
  'a switch': machine(
    `for (; out === undefined;) switch (next()) { ${all((op, body) => `case ${op}: { ${body}; break; }`).join(' ')} }`,
  ),
  'a chain of comparisons': machine(
    `while (out === undefined) { const op = next(); ${all((op, body) => `if (op === ${op}) { ${body} }`).join(' else ')} }`,
  ),
  'a table of functions': machine(TABLE, handlers()),
  'names that are put together': machine(
    "while (out === undefined) H['m' + next()]();",
    handlers((op) => `m${op}`),
  ),
  'handlers in objects': machine(
    'while (out === undefined) { const one = H[next()]; one.run(); }',
    `const H = { ${all((op, body) => `${op}: { run() { ${body} } }`).join(', ')} };`,
  ),
  'a Map': machine(
    'while (out === undefined) M.get(next())();',
    `const M = new Map([${all((op, body) => `[${op}, () => { ${body} }]`).join(', ')}]);`,
  ),
  'texts that become code': machine(
    'while (out === undefined) eval(B[next()]);',
    `const B = ${JSON.stringify(BODIES)};`,
  ),
  'handlers that pick the next one': machine(
    'let go = H[next()]; while (go) go = go();',
    `const H = { ${all((op, body) => `${op}: () => { ${body}; return out === undefined ? H[next()] : null; }`).join(', ')} };`,
  ),
  'a program that is remembered': machine(TABLE, `const D = {}; ${KEY} ${handlers()}`, REMEMBERS, HIDDEN),
  'a program that is decoded where it lies': machine(
    TABLE,
    `const seen = []; ${KEY} ${handlers()}`,
    '(seen[i] || ((C[i] ^= key(i)), (seen[i] = 1)), C[i])',
    HIDDEN,
  ),
  'a Map that remembers': machine(
    TABLE,
    `const D = new Map(); ${KEY} ${handlers()}`,
    '(D.has(i) || D.set(i, C[i] ^ key(i)), D.get(i))',
    HIDDEN,
  ),
  'a program in a text': machine(TABLE, handlers(), 'C.charCodeAt(i)', String.fromCharCode(...PROGRAM)),
};
// What each instruction is, by its address: eight rounds of the loop, and then the end.
const ROUND = ['0:1', '2:2', '4:3', '5:2', '7:4', '8:5', '10:6'];
const STEPS = [...Array.from({ length: 8 }, () => ROUND).flat(), '12:7'];
const RESULT = String(Array.from({ length: 8 }).reduce((r) => Math.imul(r + 7, 31), 5));
const open = async (source, limits) => {
  const [records] = await traceOf(source);
  return new OpenTrace(records, limits).choose({ runScript: resultOf });
};

for (const [name, source] of Object.entries(FORMS))
  test(name, options, async () => {
    const vm = await open(source);
    const { dispatch, reading, runs, score } = vm.about;
    const steps = vm.inside(1).steps.map(([address, opcode]) => `${address}:${String(opcode).replace('m', '')}`);
    assert.deepEqual(steps, STEPS);
    assert.deepEqual([runs.length, runs[0].gave, reading.detail], [1, RESULT, RESULT]);
    assert.deepEqual([score.opcodes, score.stepsExplained], [7, STEPS.length]);
    assert.equal(reading.state, 'checked', reading.assumed?.join());
    // The bytecode that a person names, and one beside it
    const { start, offset } = dispatch.fetch;
    const named = await open(source, { fetch: { start, offset } });
    assert.deepEqual(named.about.dispatch, dispatch);
    const beside = open(source, { fetch: { start, offset: offset + 1 } });
    await assert.rejects(beside, /No code is picked with what that bytecode reads/);
  });
test('a loop that is none', options, async () => {
  const source = 'let sum = 0; for (let i = 0; i < 40; i++) sum += i % 3 ? i : -i; sum';
  await assert.rejects(open(source), /^Error: No place was found where a number read from memory picks the code/);
});
