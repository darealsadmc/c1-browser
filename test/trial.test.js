// A decompiled program and its script are tried with the same inputs that nobody recorded. Each VM here is small, and
// it is known for each what has to come out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { tryNewInputs } from '../src/trial.js';
import { skip } from './hook.js';

// `head` are the arguments, `before` stands in front of the loop, `more` are further handlers.
const vm = ({ head = 'x', before = 'let r = x;', program, more = '', call }) => `(function (${head}) {
  const c = ${JSON.stringify(program)};
  let p = 0; ${before}
  while (true) switch (c[p++]) {
    case 0: r = r * 3 + c[p++] | 0; break;
    case 1: r = r ^ c[p++]; break;
    case 2: return r;
    case 3: r = r + 7 | 0; break;
    ${more}
  }
})${call}`;
const PROGRAM = [0, 5, 3, 1, 9, 3, 0, 4, 2];
const tried = async (source, change = (made) => made) => {
  const [records] = await traceOf(source);
  const { chosen } = await chooseVm(records, resultOf);
  assert.equal(chosen?.tried.verdict, 'same');
  const made = change(decompile(chosen.lifted, chosen.explained));
  return tryNewInputs(records, chosen.lifted, made, resultOf);
};

test('a right program agrees with its script for every other input', { skip }, async () => {
  const said = await tried(vm({ program: PROGRAM, call: '(5)' }));
  assert.equal(said.isEnough, true, JSON.stringify(said));
  assert.equal(said.stayed, said.tried);
  assert.ok(said.tried > 20);
  assert.deepEqual(await tried(vm({ program: PROGRAM, call: '(5)' })), said, 'the same inputs each time');
});

test('a program that is wrong for one kind of value is found, with the smallest input', { skip }, async () => {
  // Right as long as the result has no sign, as a formula is that was only seen with such numbers.
  const change = (made) => {
    const code = made.code.replace(/\breturn (.+);/, 'return ($1) < 0 ? 1 : ($1);');
    assert.notEqual(code, made.code);
    return { ...made, code };
  };
  const said = await tried(vm({ program: PROGRAM, call: '(5)' }), change);
  assert.equal(said.isEnough, false);
  assert.match(said.differs.input, /^argument 1 = -?\d+$/);
  assert.equal(said.differs.program, '1');
});

test('an input that the program does not use, and that matters, is a difference', { skip }, async () => {
  // The recorded input is worked into the program.
  const change = (made) => ({
    ...made,
    code: made.code.replace(/^function vm\((\w+) = 5\) \{/, 'function vm() { const $1 = 5;').replace('const', 'let'),
    params: made.params.filter(({ value }) => value !== 5),
  });
  const said = await tried(vm({ program: PROGRAM, call: '(5)' }), change);
  assert.equal(said.differs?.isUnused, true, JSON.stringify(said));
  assert.match(said.differs.input, /^argument 1 = /);
});

test('an argument without an effect is named, and does not keep the others from counting', { skip }, async () => {
  const said = await tried(vm({ head: 'x, debug', program: PROGRAM, call: '(5, 0)' }));
  assert.equal(said.isEnough, true, JSON.stringify(said));
  assert.match(said.unchanged.find((u) => u.name === 'argument 2').why, /^changed \d+ times without effect$/);
});

test('a constant that is equal to an argument is not taken for it', { skip }, async () => {
  const said = await tried(
    vm({
      head: 'x',
      before: 'let r = x, k = 5;',
      program: [0, 5, 4, 1, 9, 3, 4, 0, 4, 3, 2],
      more: 'case 4: r = r + k | 0; break;',
      call: '(5)',
    }),
  );
  assert.equal(said.isEnough, true, JSON.stringify(said));
  assert.equal(said.stayed, said.tried);
});

test('an input that is refused before the VM begins says nothing about the program', { skip }, async () => {
  const before = `if (typeof x !== 'number') throw new TypeError('no number'); let r = x;`;
  const said = await tried(vm({ before, program: PROGRAM, call: '(5)' }));
  assert.equal(said.differs, null, JSON.stringify(said));
  assert.ok(said.beside > 0);
});

test('a value that is worked out before the VM begins is no trial, and the reason names it', { skip }, async () => {
  const said = await tried(vm({ before: 'let r = x * 2 + 1;', program: PROGRAM, call: '(5)' }));
  assert.match(said.why, /does not come straight from an argument/);
  assert.match(said.detail, /worked out from an argument before the VM began/);
});

test('an entry of a table that was never read stops the program and is only counted', { skip }, async () => {
  const table = JSON.stringify(Array.from({ length: 256 }, (_, n) => (n * 167 + 13) & 255));
  const more = 'case 4: r = table[r & 255]; break;';
  const said = await tried(
    vm({ before: `const table = ${table}; let r = x;`, program: [0, 5, 4, 1, 9, 3, 0, 4, 3, 2], more, call: '(5)' }),
  );
  assert.equal(said.differs, null, JSON.stringify(said));
  assert.ok(said.left > said.stayed);
});

test('entries of a list and its length are inputs, and those that nobody read too', { skip }, async () => {
  const more = 'case 4: r = r + (x[c[p++]] | 0) | 0; break; case 5: r = r + x.length | 0; break;';
  const source = vm({ before: 'let r = 1;', program: [4, 0, 0, 5, 4, 2, 5, 0, 3, 2], more, call: '([7, 8, 9])' });
  const said = await tried(source);
  assert.equal(said.isEnough, true, JSON.stringify(said));
  assert.equal(said.stayed, said.tried);
});
