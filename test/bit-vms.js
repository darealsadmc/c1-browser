// VMs that read their program bit by bit. All run the same program, and each has one property of its own that hides the
// next opcode. bitVm(options) gives the script as a function of its input, a list of nine numbers.
//
//   long    a number begins with 4 bits; when the first of them is set, 2 more follow
//   keyed   the bytes are combined with a key of 4 bytes, which is made anew for each block of 4 bytes
//   moved   the handlers lie in registers that the program writes to: a number leads to another handler later
//   macro   an instruction puts a list of handlers in place, and the loop runs these before it reads on
//   inner   an instruction runs the loop once more from another position, which is put back afterwards
//   frames  the same, and the inner run has registers of its own, so the position lies in another object
const [SET, ADD, MUL, LESS, IF, MOVE, INPUT, XOR, END] = [3, 9, 14, 17, 20, 22, 25, 28, 30];
const [SWAP, BOTH, RUN, BACK] = [5, 7, 12, 19];

// hash = 1; for (n = 0; n < 9; n++) hash = Math.imul(hash ^ d[n], 31) ^ 9, and one more round of adding
const START = [
  [SET, 1, 1],
  [SET, 2, 0],
  [SET, 5, 31],
  [SET, 6, 1],
  [SET, 7, 9],
];
const ROUND = [
  [INPUT, 3, 2],
  [XOR, 1, 3],
  [MUL, 1, 5],
  [MOVE, 4, 1],
  [XOR, 1, 7],
  [ADD, 2, 6],
  [LESS, 4, 2, 7],
];
const programs = {
  plain: [...START, 'again', ...ROUND, [IF, 4, 'again'], [ADD, 1, 7], [END, 1]],
  // From then on the number for adding multiplies, and the other way round.
  moved: [...START, 'again', ...ROUND, [IF, 4, 'again'], [SWAP, ADD, MUL], [ADD, 1, 5], [MUL, 1, 7], [END, 1]],
  macro: [...START, 'again', [INPUT, 3, 2], [XOR, 1, 3], [BOTH, 1, 5, 1, 7], [ADD, 2, 6], [LESS, 4, 2, 7], [IF, 4, 'again'], [ADD, 1, 7], [END, 1]], // prettier-ignore
  inner: [...START, 'again', ...ROUND.slice(0, 2), [RUN, 'part'], ...ROUND.slice(5), [IF, 4, 'again'], [ADD, 1, 7], [END, 1], 'part', [MUL, 1, 5], [XOR, 1, 7], [BACK]], // prettier-ignore
};
const bitsOf = (n, size) => Array.from({ length: size }, (_, k) => (n >> (size - 1 - k)) & 1);
const longBits = (n) => (n < 8 ? bitsOf(n, 4) : [1, ...bitsOf(n - 8, 5)]);
const keyByte = (block, k) => ((block + 3) * 37 + k * 91) & 255;

programs.frames = programs.inner;

function assemble(program, { long, keyed }) {
  const opcode = (n) => (long ? longBits(n) : bitsOf(n, 5));
  const size = ([op, ...operands]) => opcode(op).length + operands.length * 9;
  const at = {};
  let length = 0;
  for (const i of program) {
    if (typeof i === 'string') at[i] = length;
    else length += size(i);
  }
  const bits = program
    .filter((i) => typeof i !== 'string')
    .flatMap(([op, ...operands]) => [...opcode(op), ...operands.flatMap((o) => bitsOf(at[o] ?? o, 9))]);
  return Array.from({ length: Math.ceil(bits.length / 8) }, (_, k) => {
    const byte = Number.parseInt(bits.slice(k * 8, k * 8 + 8).join('').padEnd(8, '0'), 2); // prettier-ignore
    return keyed ? byte ^ keyByte(k >> 2, k & 3) : byte;
  });
}

export function bitVm(kind = 'plain') {
  const has = Object.fromEntries(['long', 'keyed', 'moved', 'macro', 'inner', 'frames'].map((k) => [k, k === kind]));
  const bytes = assemble(programs[kind] ?? programs.plain, has);
  const byte = has.keyed
    ? `const block = at >> 5; if (block !== made) { made = block; const from = (block + 3) * 37; key = [from & 255, from + 91 & 255, from + 182 & 255, from + 273 & 255]; }
      const byte = bytes[at >> 3] ^ key[at >> 3 & 3];`
    : 'const byte = bytes[at >> 3];';
  return (input) => `(function (d) {
  const bytes = [${bytes}];
  let key, made = -1;
  const GETTERS = [(vm, n) => vm.own[n], (vm, n) => vm.shared[n]];
  const get = (vm, n) => GETTERS[n in vm.shared ? 1 : 0](vm, n);
  const read = (vm, size) => {
    let at = get(vm, 39), out = 0;
    while (size--) { ${byte} out = out << 1 | byte >> 7 - (at & 7) & 1; at++; }
    vm.own[39] = at;
    return out;
  };
  const opcode = (vm) => ${has.long ? '{ const w = read(vm, 4); return w < 8 ? w : ((w & 7) << 2 | read(vm, 2)) + 8; }' : 'read(vm, 5)'};
  const two = (what) => (vm) => { const a = read(vm, 9), b = read(vm, 9); vm.own[a] = what(vm.own[a], vm.own[b]); };
  const multiply = two((x, y) => Math.imul(x, y)), mix = two((x, y) => x ^ y);
  const vm = { own: { 39: 0 }, queue: [], shared: {
    ${SET}: (vm) => { const a = read(vm, 9); vm.own[a] = read(vm, 9); },
    ${ADD}: two((x, y) => x + y | 0), ${MUL}: multiply, ${XOR}: mix,
    ${MOVE}: two((x, y) => y),
    ${LESS}: (vm) => { const a = read(vm, 9), b = read(vm, 9); vm.own[a] = vm.own[b] < vm.own[read(vm, 9)]; },
    ${IF}: (vm) => { const a = read(vm, 9), to = read(vm, 9); if (vm.own[a]) vm.own[39] = to; },
    ${INPUT}: (vm) => { const a = read(vm, 9); vm.own[a] = d[vm.own[read(vm, 9)]]; },
    ${END}: (vm) => { vm.out = vm.own[read(vm, 9)]; },
${has.moved ? `    ${SWAP}: (vm) => { const a = read(vm, 9), b = read(vm, 9), kept = vm.shared[a]; vm.shared[a] = vm.shared[b]; vm.shared[b] = kept; },` : ''}
${has.macro ? `    ${BOTH}: (vm) => { vm.queue.push(multiply, mix); },` : ''}
${has.inner ? `    ${RUN}: (vm) => { const to = read(vm, 9), back = vm.own[39]; vm.own[39] = to; run(vm); vm.stop = false; vm.own[39] = back; }, ${BACK}: (vm) => { vm.stop = true; },` : ''}
${
  has.frames
    ? `    ${RUN}: (vm) => {
      const to = read(vm, 9), kept = vm.own;
      vm.own = { 1: kept[1], 5: kept[5], 7: kept[7], 39: to };
      run(vm);
      vm.stop = false;
      kept[1] = vm.own[1];
      vm.own = kept;
    }, ${BACK}: (vm) => { vm.stop = true; },`
    : ''
}
  } };
  const run = (vm) => {
    while (!vm.stop && vm.out === undefined) {
${has.frames ? `      const at = vm.own[39]; if (at < 0) throw new Error('at ' + at);` : ''}
      const handler = ${has.macro ? 'vm.queue.length ? vm.queue.shift() : ' : ''}get(vm, opcode(vm));
      handler(vm);
    }
    return vm.out;
  };
  return run(vm);
})(${JSON.stringify(input)})`;
}
export const BIT_VMS = ['plain', 'long', 'keyed', 'moved', 'macro', 'inner', 'frames'];
