// Programs whose position counts whole instructions, `C[p * 4]`, or that are written in a text. Their code has to be as
// readable as that of the same program in a plain list: nothing of reading the program stays in it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// Four numbers for each instruction: opcode a b c. Five rounds of `r0 = (r0 ^ r1) * 3`.
const LOOP = [1, 0, 0, 7, 2, 0, 1, 0, 3, 0, 0, 3, 4, 2, 2, 1, 5, 2, 5, 1, 6, 0, 0, 9, 7, 0, 0, 0];
const loop = (x) => {
  let h = (Math.imul(5, 31) + 7) | 0;
  for (let i = 0; i < 5; i++) h = ((h ^ x) * 3) | 0;
  return h + 9;
};
// `C(n)` is how the interpreter reads the n-th number of the instruction, `go` how it sets the position.
const handlers = (C, go) => `
  case 1: r[${C(1)}] = Math.imul(r[${C(2)}], 31) + ${C(3)} | 0; break;
  case 2: r[${C(1)}] ^= r[${C(2)}]; break;
  case 3: r[${C(1)}] = r[${C(2)}] * ${C(3)} | 0; break;
  case 4: r[${C(1)}] = r[${C(2)}] + ${C(3)}; break;
  case 5: if (r[${C(1)}] < ${C(2)}) ${go(C(3))}; break;
  case 6: r[${C(1)}] += ${C(3)}; break;
  case 7: return r[${C(1)}];`;
const vm =
  ({ setup, head = 'const q = p++;', C, go = (to) => `p = ${to}`, more = '' }) =>
  (x) => `(function (x) {
    ${setup}
    const r = [5, x, 0, 0];
    let p = 0;
    while (true) {
      ${head}
      switch (${C(0)}) {${handlers(C, go)} ${more}}
    }
  })(${x})`;
const quoted = JSON.stringify;
const list = (program) => `const C = ${quoted(program)};`;
const lettersOf = (program, letters) => program.map((n) => letters[n >> 4] + letters[n & 15]).join('');
const HEX = '0123456789abcdef';
const OWN = 'qwertyuiopasdfgh';
const asText = (take, text = lettersOf(LOOP, HEX), more = '') => ({
  setup: `const T = '${text}'; ${more} const D = (n) => ${take};`,
  C: (n) => `D(q * 4 + ${n})`,
});

const read = async (script, x = 9) => {
  const choice = await chooseVm((await traceOf(script(x)))[0], resultOf);
  const { lifted, explained } = choice.chosen ?? {};
  return { reading: readingOf(choice), ...(lifted && decompile(lifted, explained)) };
};
// Runs the code with other inputs than the recorded one. `registers`: the list of registers that it takes, or none.
const isRight = ({ code, params }, x, expected) => {
  const given = params.map(({ value }) => (typeof value === 'object' ? [5, x, 0, 0] : value === 9 ? x : value));
  assert.equal(new Function(`return ${code}`)()(...given), expected, `for ${x}:\n${code}`);
};
const INPUTS = [9, 0, 1, -7, 123456, 0.5];

const plain = { setup: list(LOOP), head: 'const q = p; p += 4;', C: (n) => `C[q + ${n}]`, go: (to) => `p = ${to} * 4` };
const FORMS = {
  'p * 4': { setup: list(LOOP), C: (n) => `C[q * 4 + ${n}]` },
  '4 * p, the constant first': { setup: list(LOOP), C: (n) => `C[${n} + 4 * q]` },
  'p << 2 | n': { setup: list(LOOP), C: (n) => `C[q << 2 | ${n}]` },
  'p * 4 in a variable': { setup: list(LOOP), head: 'const at = p * 4; p++;', C: (n) => `C[at + ${n}]` },
  'behind a head of three numbers': { setup: list([9, 9, 9, ...LOOP]), C: (n) => `C[3 + q * 4 + ${n}]` },
  'a jump that adds': { setup: list(LOOP), C: (n) => `C[q * 4 + ${n}]`, go: (to) => `p += ${to} - 5` },
  'the position in an object': {
    setup: `${list(LOOP)} const m = { p: 0 };`,
    head: 'const q = m.p++;',
    C: (n) => `C[q * 4 + ${n}]`,
    go: (to) => `m.p = ${to}`,
  },
  'a key that is the position': {
    setup: list(LOOP.map((v, n) => v ^ (n >> 2))),
    C: (n) => `(C[q * 4 + ${n}] ^ q)`,
  },
  'hex, slice': asText('parseInt(T.slice(n * 2, n * 2 + 2), 16)'),
  'upper case hex, Number.parseInt': asText(
    'Number.parseInt(T.substr(n * 2, 2), 16)',
    lettersOf(LOOP, HEX.toUpperCase()),
  ),
  'pairs of letters': asText(
    '(T.charCodeAt(n * 2) - 65) * 16 + T.charCodeAt(n * 2 + 1) - 65',
    lettersOf(LOOP, 'ABCDEFGHIJKLMNOP'),
  ),
  'an own alphabet': asText(
    'A.indexOf(T[n * 2]) * 16 + A.indexOf(T[n * 2 + 1])',
    lettersOf(LOOP, OWN),
    `const A = '${OWN}';`,
  ),
  'hex with a key for each place': asText(
    'parseInt(T.slice(n * 2, n * 2 + 2), 16) ^ (n * 13 & 255)',
    lettersOf(
      LOOP.map((v, n) => v ^ ((n * 13) & 255)),
      HEX,
    ),
  ),
};
const READS = /parseInt|charCodeAt|fromCharCode|indexOf|slice|substr|code\[|\* 4|<< 2/;

for (const [name, form] of Object.entries(FORMS))
  test(`nothing of reading the program stays in the code: ${name}`, { skip }, async () => {
    const [control, made] = [await read(vm(plain)), await read(vm(form))];
    assert.equal(made.reading.state, 'checked', String(made.reading.why));
    assert.doesNotMatch(made.code, READS, made.code);
    assert.equal(made.code.split('\n').length, control.code.split('\n').length, made.code);
    for (const x of INPUTS) isRight(made, x, loop(x));
  });

test('operands that are read ahead of their instruction are numbers in the code', { skip }, async () => {
  const fetch = ['a', 'b', 'c', 'd'].map((v, n) => `${v} = C[p * 4 + ${n}];`).join(' ');
  const made = await read(
    vm({
      setup: `${list(LOOP)} let a = C[0], b = C[1], c = C[2], d = C[3];`,
      head: `p++; const O = a, A = b, B = c, D = d; ${fetch}`,
      C: (n) => ['O', 'A', 'B', 'D'][n],
      go: (to) => `{ p = ${to}; ${fetch} }`,
    }),
  );
  assert.equal(made.reading.state, 'checked', String(made.reading.why));
  assert.doesNotMatch(made.code, READS, made.code);
  for (const x of INPUTS) isRight(made, x, loop(x));
});

test('a program that calls is found with its functions when it keeps numbers of instructions', { skip }, async () => {
  const CALLS = [1, 0, 0, 7, 8, 0, 0, 5, 8, 0, 0, 5, 4, 2, 2, 1, 7, 0, 0, 0, 2, 0, 1, 0, 3, 0, 0, 3, 9, 0, 0, 0];
  const more = (C) => `case 8: back.push(p); p = ${C(3)}; break; case 9: p = back.pop(); break;`;
  const at = (n) => `C[q * 4 + ${n}]`;
  const text = asText('parseInt(T.slice(n * 2, n * 2 + 2), 16)', lettersOf(CALLS, HEX), 'const back = [];');
  for (const form of [
    { setup: `${list(CALLS)} const back = [];`, C: at, more: more(at) },
    { ...text, more: more(text.C) },
  ]) {
    const made = await read(vm(form));
    assert.equal(made.reading.state, 'checked', String(made.reading.why));
    assert.doesNotMatch(made.code, READS, made.code);
    assert.equal(made.code.match(/=> \{/g)?.length, 1, made.code);
    const twice = (x) => [1, 2].reduce((h) => ((h ^ x) * 3) | 0, (Math.imul(5, 31) + 7) | 0);
    for (const x of INPUTS) isRight(made, x, twice(x));
  }
});

test('the position is a value as any other if the program uses it', { skip }, async () => {
  const program = [1, 0, 0, 7, 8, 3, 0, 0, 2, 0, 1, 0, 8, 2, 0, 0, 4, 0, 0, 1, 9, 0, 0, 0];
  const C = (n) => `C[q * 4 + ${n}]`;
  const more = `case 8: r[${C(1)}] = p; break; case 9: return r[0] + r[3] * 100 + r[2] * 1000 + p * 10000;`;
  const made = await read(vm({ setup: list(program), C, more }));
  assert.equal(made.reading.state, 'checked', String(made.reading.why));
  for (const x of INPUTS) isRight(made, x, (162 ^ x) + 1 + 2 * 100 + 4 * 1000 + 6 * 10000);
});

// Instruction 1 writes the third operand of instruction 2 in each round.
test('a program that writes over its operands is not read ahead of that', { skip }, async () => {
  const program = [1, 0, 0, 7, 8, 11, 0, 2, 4, 0, 0, 99, 2, 0, 1, 0, 4, 2, 2, 1, 5, 2, 3, 1, 7, 0, 0, 0];
  const C = (n) => `C[q * 4 + ${n}]`;
  const more = `case 8: C[${C(1)}] = r[2] + 3; break;`;
  const { reading, code } = await read(vm({ setup: list(program), C, more }));
  assert.equal(reading.state, 'checked', String(reading.why));
  assert.doesNotMatch(code, /\+ 99\b/, code);
});

// The first round comes to instruction 1 from the one that loads 7, and all others from a jump, with another number.
test('a number that the instruction before loaded is no operand of the next one', { skip }, async () => {
  const program = [1, 0, 7, 2, 0, 31, 3, 0, 3, 4, 1, 1, 5, 4, 1, 6, 0, 0];
  const expected = (x) => {
    let [h, last] = [x, 7];
    for (let n = 0; n < 4; n++) [h, last] = [(Math.imul(h, 31) + last) | 0, ((Math.imul(h, 31) + last) | 0) & 3];
    return h;
  };
  const HELD = {
    'in a variable': ['let last = 0;', (v) => `last = ${v}`, 'last'],
    'on a stack': ['const s = [];', (v) => `s.push(${v})`, 's.pop()'],
    'in a register': ['', (v) => `r[2] = ${v}`, 'r[2]'],
  };
  for (const [name, [setup, put, take]] of Object.entries(HELD))
    for (const [head, C] of [
      ['const q = p++;', (n) => `C[q * 3 + ${n}]`],
      ['const q = p; p += 1;', (n) => `C[(q << 1) + q + ${n}]`],
      ['const at = p * 3, a = C[at + 1], b = C[at + 2]; p++;', (n) => ['C[at]', 'a', 'b'][n]],
    ]) {
      const script = (x) => `(function (x) {
        ${list(program)} ${setup}
        const r = [x, 0, 0];
        let p = 0;
        while (true) {
          ${head}
          switch (${C(0)}) {
            case 1: ${put(C(2))}; break;
            case 2: r[0] = Math.imul(r[0], ${C(2)}) + ${take} | 0; break;
            case 3: ${put(`r[0] & ${C(2)}`)}; break;
            case 4: r[${C(1)}] += ${C(2)}; break;
            case 5: if (r[1] < ${C(1)}) p = ${C(2)}; break;
            case 6: return r[0];
          }
        }
      })(${x})`;
      assert.equal((0, eval)(script(5)), expected(5)); // Our own code, see above
      const { reading, code, params } = await read(script, 5);
      assert.equal(reading.state, 'checked', `${name}, ${head}: ${reading.why}`);
      for (const x of INPUTS) {
        const given = params.map(({ value }) => (typeof value === 'object' ? [x, 0, 0] : value === 5 ? x : value));
        assert.equal(new Function(`return ${code}`)()(...given), expected(x), `${name}, ${head}, ${x}:\n${code}`);
      }
    }
});
