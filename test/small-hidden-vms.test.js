// Small VMs that hide their opcode behind loops and getters: with switches instead of functions, few instructions, or
// instructions of one length. src/call-sites.js does not count them as a dispatcher, so the formulas have to find them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callSites, callSitesText } from '../src/call-sites.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const bitsOf = (n, size) => Array.from({ length: size }, (_, k) => (n >> (size - 1 - k)) & 1);
const packed = (code, sizes) => {
  const bits = code.flatMap(([op, ...own]) => [...bitsOf(op, sizes[0]), ...own.flatMap((o) => bitsOf(o, sizes[1]))]);
  return Array.from({ length: Math.ceil(bits.length / 8) }, (_, k) =>
    Number.parseInt(bits.slice(k * 8, k * 8 + 8).join('').padEnd(8, '0'), 2)); // prettier-ignore
};
// The opcode and the operands are put together from bits in a loop, and a table of getters says where a register lies.
// `run` is the loop of the VM, from the opcode to what it does.
const vm = (code, run) => (h, n) => `(function (d) {
  const bytes = [${packed(code, [5, 9])}];
  const GETTERS = [(vm, n) => vm.own[n], (vm, n) => vm.shared[n]];
  const get = (vm, n) => GETTERS[n in vm.shared ? 1 : 0](vm, n);
  const read = (vm, size) => {
    let at = get(vm, 39), out = 0;
    while (size--) { out = out << 1 | bytes[at >> 3] >> 7 - (at & 7) & 1; at++; }
    vm.own[39] = at;
    return out;
  };
  const vm = { own: { 39: 0, 1: d[0], 2: d[1] }, shared: {}, out: undefined }, own = () => read(vm, 9);
  ${run}
  return vm.out;
})([${h}, ${n}])`;

const [MIX, ADD, LOOP, END] = [
  'vm.own[1] = Math.imul(vm.own[1], own()) ^ own();',
  'vm.own[1] = vm.own[1] + own() | 0;',
  'const to = own(); if (--vm.own[2]) vm.own[39] = to;',
  'vm.out = vm.own[1];',
];
const table = (all) => `vm.shared = { ${all.map((one, n) => `${n}: () => { ${one} }`)} };
  while (vm.out === undefined) { const handler = get(vm, read(vm, 5)); handler(vm); }`;
const choice = (all) => `while (vm.out === undefined) switch (read(vm, 5)) {
    ${all.map((one, n) => `case ${n}: { ${one} break; }`).join('\n    ')}
    default: throw new Error('no such instruction');
  }`;
const chain = (all) => `while (vm.out === undefined) { const op = read(vm, 5);
    ${all.map((one, n) => `if (op === ${n}) { ${one} }`).join(' else ')}
  }`;
const inCall = (
  all,
) => `const step = (op) => { switch (op) { ${all.map((one, n) => `case ${n}: { ${one} return; }`).join('\n    ')} } };
  while (vm.out === undefined) step(read(vm, 5));`;

// prettier-ignore
const FEW = [[1, 77], [0, 31, 5], [1, 9], [0, 17, 90], [1, 3], [2, 14], [3]];
// Every instruction has 23 bits, and it only goes back to its beginning.
// prettier-ignore
const EVEN = [[0, 31, 4], [1, 5, 2], [4, 1, 3], [1, 9, 9], [0, 17, 1], [5, 90, 8], [1, 3, 3], [2, 0, 0], [3, 0, 0]];
const SAME = [
  MIX,
  'vm.own[1] = vm.own[1] + own() + own() | 0;',
  'const to = own(); own(); if (--vm.own[2]) vm.own[39] = to;',
  'vm.out = vm.own[1];',
  'vm.own[1] = vm.own[1] ^ vm.own[own()] + own();',
  'vm.own[1] = vm.own[1] - own() * own() | 0;',
];
// An instruction puts two handlers in the place of each other, so a number does not always lead to one of them.
// prettier-ignore
const SWAPPED = [[1, 77], [0, 31, 5], [1, 9], [2, 14], [4, 0, 1], [0, 3], [1, 17, 90], [3]];
const SWAP = 'const a = own(), b = own(), kept = vm.shared[a]; vm.shared[a] = vm.shared[b]; vm.shared[b] = kept;';
const SHAPES = { 'handlers are swapped': vm(SWAPPED, table([MIX, ADD, LOOP, END, SWAP])) };
for (const [how, make] of Object.entries({ table, switch: choice, chain, 'switch in a function': inCall })) {
  SHAPES[`${how}, 4 instructions and 21 steps`] = vm(FEW, make([MIX, ADD, LOOP, END]));
  SHAPES[`${how}, instructions of one length and only back to the beginning`] = vm(EVEN, make(SAME));
}
for (const [name, script] of Object.entries(SHAPES))
  test(name, { skip }, async () => {
    const [records] = await traceOf(script(1234, 4));
    const found = await chooseVm(records, resultOf);
    const { state, why } = readingOf(found);
    assert.equal(state, 'checked', why.join('; '));

    assert.equal(found.chosen.explained.score.stepsExplained, found.chosen.lifted.steps.length);
  });

const PIPES = {
  'steps of a pipe in rounds': `const add = (x) => x + 3 | 0, mul = (x) => Math.imul(x, 31), mix = (x) => x ^ 77;
    const all = [add, mul, add, mix, mul, add, add, mix, mul, mix, add, mul];
    let h = 5; for (let k = 0; k < 4; k++) for (let i = 0; i < all.length; i++) h = all[i](h); h`,
  'steps of a pipe picked by a list of numbers': `(function (h, n) {
    const all = { get(n) { return this.own[n]; }, own: [(x) => x + 3 | 0, (x) => Math.imul(x, 31), (x) => x ^ 77] };
    const order = [0, 1, 0, 2, 1, 0, 0, 2, 1, 2, 0, 1];
    for (let k = 0; k < n; k++) for (const i of order) h = all.get(i)(h);
    return h; })(5, 4)`,
  'letters written by their kind': `(function (text, n) { let out = 0;
    const kinds = [() => { out += 2; }, () => { out += 5; }, () => { out ^= 9; }], pick = (c) => kinds[c % 3];
    for (let k = 0; k < n; k++) for (let i = 0; i < text.length; i++) pick(text.charCodeAt(i))();
    return out; })('a text of no kind', 3)`,
};
for (const [name, script] of Object.entries(PIPES))
  test(`${name}: no VM that is certain`, { skip }, async () => {
    const [records] = await traceOf(script);
    const { chosen } = await chooseVm(records, resultOf);
    assert.notEqual(chosen?.verdict?.verdict ?? chosen?.verdict, 'vm');
    assert.equal(callSitesText(callSites(records)), '');
  });
