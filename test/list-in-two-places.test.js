// A list of the interpreter that also lies in another object can be written there. Its entries are no variables then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { peeled } from '../src/peel.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 0 take an entry, 1 write through the other way, 2 add, 3 multiply, 4 end, 5 turn to the other list
const bodies = (write, turn = '') => [
  'R[a] = K[b];',
  write,
  'R[a] = R[a] + R[b] | 0;',
  'R[a] = Math.imul(R[a], 31);',
  'return R[a];',
  turn,
];
const TAKEN = [0, 1, 2, 4].flatMap((n) => [0, 3, n % 4, 2, 2, 3, 3, 2, 0]);
const PLAIN = [...TAKEN, 1, 0, 1, ...TAKEN, 1, 1, 0, ...TAKEN, 4, 2, 0];
const TURNED = [...TAKEN, 1, 0, 1, 5, 0, 0, 1, 1, 0, ...TAKEN, 4, 2, 0];
const KINDS = {
  'a list of functions': (all) => [
    `const H = [${all.map((b) => `(a, b) => { ${b} }`)}];`,
    'const is = H[c[p++]](c[p++], c[p++]); if (is !== undefined) return is;',
  ],
  'a switch': (all) => [
    '',
    `const op = c[p++], a = c[p++], b = c[p++]; switch (op) { ${all.map((b, n) => `case ${n}: ${b} break;`).join(' ')} }`,
  ],
  questions: (all) => [
    '',
    `const op = c[p++], a = c[p++], b = c[p++]; ${all.map((b, n) => `if (op === ${n}) { ${b} }`).join(' else ')}`,
  ],
};
const WRITES = '[R[a] & 3] = R[b];';
// How else the list is reached: [what is made before, what the instruction does]
const WAYS = {
  'an object': ['const box = { k: K };', `box.k${WRITES}`],
  'an object in an object': ['const box = { in: { k: K } };', `box.in.k${WRITES}`],
  'an object of a class': ['class Box { constructor(k) { this.k = k; } } const box = new Box(K);', `box.k${WRITES}`],
  'another list': ['const all = [K];', `all[0]${WRITES}`],
  'another variable': ['const L = K;', `L${WRITES}`],
  'an object that a call looks into': ['const box = { k: K };', 'box.k.fill(R[b], R[a] & 3, (R[a] & 3) + 1);'],
  'a variable that a call looks into': ['const L = K;', 'L.fill(R[b], R[a] & 3, (R[a] & 3) + 1);'],
  'a variable that changes': ['let at = { k: K };', `at.k${WRITES} at = { k: at.k };`],
};
const sourceOf = (code, kind, [made, write], turn) => {
  const [before, step] = KINDS[kind](bodies(write, turn));
  return `function f(x, y) { const c = [${code}], R = [x, y, 0, 0], K = [4, 8, 15, 16], M = [1, 2, 3, 5]; let p = 0;
    ${made} ${before} for (;;) { ${step} } }`;
};

async function read(source) {
  const choice = await chooseVm((await traceOf(`${source}\nf(4, 5);`))[0], resultOf);
  const { chosen } = choice;
  return { reading: readingOf(choice), chosen, made: chosen && decompile(chosen.lifted, chosen.explained) };
}
const INPUTS = [[4, 5], [1, 1], [2, -7], [7, 0], [3, 1e9], [0, 3]]; // prettier-ignore
// The lists are parameters of the program, so they are made anew for each call, as they were in the recording.
const isSame = (source, { made, chosen }) => {
  const own = vm.runInNewContext(`${source} f`);
  const [first, second] = [4, 5].map((v) => made.params.findIndex((p) => p.value === v));
  assert.ok(first >= 0 && second >= 0, made.code);
  for (const input of INPUTS) {
    const params = made.params.map((p) => ({ ...p }));
    [params[first].value, params[second].value] = input;
    const { lines, call } = peeled({ ...made, params }, chosen.lifted.globals);
    assert.equal(vm.runInNewContext(`${lines.join('\n')}\n${call}`), own(...input), made.code);
  }
};

for (const [where, way] of Object.entries(WAYS))
  for (const kind of Object.keys(KINDS))
    test(`a list that also lies in ${where} stays one list, ${kind}`, { skip }, async () => {
      const source = sourceOf(PLAIN, kind, way);
      const { reading, ...program } = await read(source);
      assert.match(reading.state, /^(checked|fits)$/, `${reading.why}\n${program.made?.code}`);
      isSame(source, program);
    });

for (const kind of Object.keys(KINDS)) {
  test(`a list that lies nowhere else is still written as variables, ${kind}`, { skip }, async () => {
    const source = sourceOf(PLAIN, kind, ['const box = { k: M };', `box.k${WRITES}`]);
    const { reading, ...program } = await read(source);
    assert.match(reading.state, /^(checked|fits)$/, `${reading.why}\n${program.made?.code}`);
    assert.match(program.made.code, /\+ 15 \| 0/);
    isSame(source, program);
  });
  test(`the object turns to another list, ${kind}`, { skip }, async () => {
    const source = sourceOf(TURNED, kind, ['const box = { k: K };', `box.k${WRITES}`], 'box.k = box.k === K ? M : K;');
    const { reading, ...program } = await read(source);
    if (/^(checked|fits|assumed)$/.test(reading.state)) isSame(source, program);
  });
}
