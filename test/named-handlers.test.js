// VMs that find their handlers by a name or in a Map, and not in a list by a number.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { outside } from './hostile.js';
import { skip } from './hook.js';

// r0 = 0; r1 = input; do { r0 = r0 * 3 + r1; r1 = r1 - 1 } while (r1); return r0
const PROGRAM = [1, 0, 0, 2, 0, 1, 1, 2, 1, 3, 1, 2, 4, 1, 3, 5, 0];
const AT = [0, 3, 6, 9, 12, 15]; // Where its instructions begin
const DOES = {
  1: 'const x = C[i++]; r[x] = C[i++];',
  2: 'const x = C[i++], y = C[i++]; r[x] = r[x] * 3 + r[y];',
  3: 'const x = C[i++], y = C[i++]; r[x] = r[x] - r[y];',
  4: 'const x = C[i++], to = C[i++]; if (r[x]) i = to;',
  5: 'out = r[C[i++]]; isOn = false;',
};
const NAMES = { 1: 'set', 2: 'mix', 3: 'less', 4: 'again', 5: 'end' };
const handlers = (nameOf) =>
  Object.entries(DOES)
    .map(([n, does]) => `${nameOf(n)}: function () { ${does} }`)
    .join(',\n');
const vm =
  (table, pick, program = PROGRAM) =>
  (input) =>
    `(function (C, input) { let i = 0, out, isOn = true; const r = [0, input]; ${table}
    while (isOn) ${pick}; return out; })(${JSON.stringify(program)}, ${input})`;
const named = PROGRAM.map((n, at) => (AT.includes(at) ? NAMES[n] : n));

const VMS = {
  'a name with a number in it': vm(`const M = { ${handlers((n) => `m${n}`)} };`, "M['m' + C[i++]]()"),
  'names in the program': vm(`const M = { ${handlers((n) => NAMES[n])} };`, 'M[C[i++]]()', named),
  'a list of names': vm(
    `const M = { ${handlers((n) => NAMES[n])} }, N = ${JSON.stringify(Object.values(NAMES))};`,
    'M[N[C[i++] - 1]]()',
  ),
  'methods of a class': vm(
    `class V { ${Object.entries(DOES).map(([n, does]) => `op_${n}() { ${does} }`).join(' ')}
      step() { this['op_' + C[i++]](); } }
    const v = new V();`,
    'v.step()',
  ),
  'a Map': vm(
    `const M = new Map([${Object.entries(DOES).map(([n, does]) => `[${n}, function () { ${does} }]`)}]);`,
    'M.get(C[i++])()',
  ),
}; // prettier-ignore

function answer(input) {
  let sum = 0;
  for (let n = input; n; n--) sum = sum * 3 + n;
  return sum;
}

for (const [name, source] of Object.entries(VMS)) {
  test(`handlers are found by ${name}`, { skip }, async () => {
    const [records] = await traceOf(source(7));
    const { chosen } = await chooseVm(records, resultOf);
    assert.ok(chosen);
    assert.equal(chosen.tried.verdict, 'same', JSON.stringify(chosen.tried));
    const { opcodes, explained } = chosen.explained.score;
    assert.deepEqual([opcodes, explained], [5, 5]);
    const { code, params } = decompile(chosen.lifted, chosen.explained);
    assert.deepEqual(params.map((p) => p.value), [7], code); // prettier-ignore
    const stop = (why) => assert.fail(`stopped: ${why}`);
    const again = new Function('stopped', 'unexplained', `return (${code})`)(stop, stop);
    for (const input of [1, 2, 12]) assert.equal(again(input), answer(input), code);
  });
}

test('one is asked for by its name, which is text of the page', { skip }, async (t) => {
  const { store, file } = desk(t);
  const recording = file('a.js', VMS['names in the program'](7));
  const { opcodes, total } = await harness(store).call('vm', { recording, show: 'opcodes', opcode: 'less' });
  assert.equal(total, 1);
  assert.equal(opcodes[0].opcode, 'less');
  const { call } = harness(store, { typed: true, mask: true });
  for (const show of ['summary', 'opcodes', 'listing', 'code']) {
    const told = outside(JSON.parse(JSON.stringify(await call('vm', { recording, show })))).join('\n');
    assert.doesNotMatch(told, /\b(mix|less)\b/, told);
  }
});
