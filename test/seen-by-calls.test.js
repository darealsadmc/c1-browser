// #550: a call can look into a list without being given it, through another object that the list lies in. What was
// written in front of the call and again behind it was lost, or no VM was found at all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const OWN = 'const own = { v: a };';
const LOG = 'const log = [], add = (v) => log.push(JSON.stringify(v));';
const FORMS = {
  'in a new object': ['const s = JSON.stringify({ v: x });'],
  'in a list in a list': ['const s = [[x], 3].join();'],
  'as a text': ['const s = String([x]);'],
  'in an object that was there before': ['const s = JSON.stringify(own);', OWN],
  'in a copy of a list': ['const s = JSON.stringify([x].concat([1]));'],
  'in an object that another one was put into': ['const s = JSON.stringify(Object.assign({}, { v: x }));'],
  'by a function of the script': ['add({ v: x }); const s = log[0];', LOG],
  'given itself': ['const s = JSON.stringify(x);'],
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[1, 2, 3], 2, 0],
  [[8, 9], 7, 9],
];
async function holds(source) {
  const vm = await read(source, INPUTS[0]);
  assert.match(vm.state, /^(checked|fits)$/, String(vm.why));
  for (const inputs of INPUTS) assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), vm.made.code);
}
for (const [kind, make] of Object.entries(KINDS))
  for (const [name, [call, own = '']] of Object.entries(FORMS)) {
    test(`a call sees what is overwritten behind it, ${name} (${kind})`, { skip }, () =>
      holds(make(`x[1] = y; ${call} x[1] = 0; r[t] = s + y;`, own)),
    );
  }
// Two operands can name one place in one instruction and two places in another.
for (const [kind, make] of Object.entries(KINDS))
  test(`the same where an input picks the entry (${kind})`, { skip }, () =>
    holds(make('x[t - 3] = y; const s = JSON.stringify(own); x[0] = 9; r[t] = s + y;', OWN)),
  );
