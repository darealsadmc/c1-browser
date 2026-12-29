// A plain VM that can be made as large as wanted in one direction at a time: the length of its program, the number of
// its opcodes, how many instructions run, and how the program is kept in the script. The rest is easy on purpose, so
// what breaks does so because of the size.
//
// The program is a loop whose pieces are spread over the whole length, with instructions between them that never run,
// as in a protected script where one visit reaches a small part. Every number of it is a byte.
import { randomFrom } from '../blind/random.js';
import { walk } from './truth.js';

export const FORMS = ['list', 'typed', 'text', 'base64', 'packed'];
const DISTINCT = 100; // More opcodes than this are doubles of others
const REGISTERS = 7; // r7 counts the rounds
const PIECE = 12; // Instructions in one go, before a jump to the next piece
const SHOWN = 3; // Rounds that are looked at
const RAN = 4; // One instruction in so many is in the loop

const SPECIAL = {
  set: { size: 5, code: 'r[a] = (P(p++) << 16) | (P(p++) << 8) | P(p++);' },
  jump: { size: 4, code: 'p = (a << 16) | (P(p++) << 8) | P(p++);' },
  loop: { size: 5, code: 'r[a]--; t = (P(p++) << 16) | (P(p++) << 8) | P(p++); if (r[a] > 0) p = t;' },
  end: { size: 2, code: 'return r[a];' },
};
const FAMILIES = [
  (k) => `(x + y + ${k}) | 0`,
  (k) => `(x - y - ${k}) | 0`,
  (k) => `x ^ y ^ ${k}`,
  (k) => `(x | y) ^ ${k}`,
  (k) => `(x & y) + ${k}`,
  (k) => `Math.imul(x, ${2 * k + 1}) ^ y`,
  (k) => `(x << ${(k % 30) + 1}) ^ y`,
  (k) => `(x >>> ${(k % 30) + 1}) + y | 0`,
];

/** The opcodes: { number, name, size, code } in the order of the interpreter, some of them doing the same. */
function opcodesFor(count, random) {
  const special = Object.entries(SPECIAL).map(([name, about]) => ({ name, ...about }));
  const plain = Array.from({ length: Math.min(count, DISTINCT) - special.length }, (_, n) => {
    const text = FAMILIES[n % FAMILIES.length](n + 3);
    return { name: `math${n}`, size: 4, text, code: `x = r[P(p++)]; y = r[P(p++)]; r[a] = ${text};` };
  });
  const kinds = [...special, ...plain];
  const all = Array.from({ length: count }, (_, n) => kinds[n] ?? random.pick(plain));
  const numbers = random.shuffled(all.map((_, n) => n));
  return random.shuffled(all.map((kind, n) => ({ ...kind, number: numbers[n] })));
}

const wide = (value) => [value >> 16, (value >> 8) & 255, value & 255];

/** The program as bytes, and every instruction of it by its address. */
function programFor({ length, steps }, opcodes, random) {
  const named = (name) => random.pick(opcodes.filter((opcode) => opcode.name === name));
  const plain = opcodes.filter(({ text }) => text);
  const bytes = [];
  const instructions = new Map();
  const put = (opcode, ...operands) => {
    const at = bytes.length;
    instructions.set(at, { number: opcode.number, name: opcode.name, size: opcode.size, text: opcode.text, operands });
    bytes.push(opcode.number, ...operands);
    return at;
  };
  const math = () => put(random.pick(plain), ...Array.from({ length: 3 }, () => random.below(REGISTERS)));
  const aim = (at, to) => {
    const { size, operands } = instructions.get(at);
    bytes.splice(at + size - 3, 3, ...wide(to));
    operands.splice(operands.length - 3, 3, ...wide(to));
  };

  const inLoop = Math.max(PIECE, Math.floor(Math.min(length / 4 / RAN, steps / 4)));
  const pieces = Math.ceil(inLoop / PIECE);
  const rounds = Math.max(2, Math.round(steps / (pieces * (PIECE + 1))));
  const between = Math.max(0, Math.floor((length - 12 - pieces * (PIECE * 4 + 4)) / pieces / 4));
  const start = put(named('set'), REGISTERS, ...wide(rounds)) + 5;
  for (let piece = 0; piece < pieces; piece++) {
    for (let n = 0; n < PIECE; n++) math();
    const isLast = piece === pieces - 1;
    if (isLast) aim(put(named('loop'), REGISTERS, 0, 0, 0), start);
    const jump = put(named('jump'), 0, 0, 0);
    for (let n = 0; n < between; n++) math();
    aim(jump, bytes.length);
  }
  put(named('end'), 0);
  return { bytes, instructions, rounds };
}

// ---- How the script keeps its program

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const asText = (bytes) => `"${bytes.map((byte) => `\\x${byte.toString(16).padStart(2, '0')}`).join('')}"`;

// Copies of what came before as [128 + length - 4, distance, distance], all else as [length - 1, bytes…].
export function pack(bytes) {
  const out = [];
  const last = new Map();
  let plain = [];
  const flush = () => {
    for (; plain.length; plain = plain.slice(128)) out.push(Math.min(plain.length, 128) - 1, ...plain.slice(0, 128));
  };
  for (let at = 0; at < bytes.length;) {
    const key = bytes.slice(at, at + 4).join();
    const from = last.get(key);
    last.set(key, at);
    let size = 0;
    if (from !== undefined && at - from < 65536) {
      while (size < 131 && at + size < bytes.length && bytes[from + size] === bytes[at + size]) size++;
    }
    if (size >= 4) {
      flush();
      out.push(124 + size, (at - from) >> 8, (at - from) & 255);
      at += size;
    } else plain.push(bytes[at++]);
  }
  flush();
  return out;
}

const KEPT = {
  list: (bytes) => `var code = [${bytes.join()}];`,
  typed: (bytes) => `var code = new Uint8Array([${bytes.join()}]);`,
  text: (bytes) => `var code = ${asText(bytes)};`,
  base64: (
    bytes,
  ) => `var letters = "${LETTERS}", packed = "${Buffer.from(bytes).toString('base64').replace(/=+$/, '')}";
var code = [];
for (var i = 0, held = 0, bits = 0; i < packed.length; i++) {
  held = (held << 6 | letters.indexOf(packed[i])) & 65535;
  bits += 6;
  if (bits >= 8) { bits -= 8; code.push(held >> bits & 255); }
}`,
  packed: (bytes) => `var packed = ${asText(pack(bytes))}, code = [], i = 0;
while (i < packed.length) {
  var kind = packed.charCodeAt(i++), n;
  if (kind < 128) for (n = 0; n <= kind; n++) code.push(packed.charCodeAt(i++));
  else {
    var back = packed.charCodeAt(i++) << 8 | packed.charCodeAt(i++);
    for (n = 0; n < kind - 124; n++) code.push(code[code.length - back]);
  }
}`,
};

const HELD = {
  typed: (bytes) => new Uint8Array(bytes),
  text: (bytes) => bytes.map((byte) => String.fromCharCode(byte)).join(''),
};

/**
 * { script(args), answer(args), layer }: `length` bytes of program, `opcodes` numbers that pick code, about `steps`
 * instructions that run, and the form it is kept in. The layer is as in truth.js.
 */
export function sizedVm({ length, opcodes: count, steps, form, seed = 1 }) {
  const random = randomFrom(seed);
  const opcodes = opcodesFor(count, random);
  const { bytes, instructions, rounds } = programFor({ length, steps }, opcodes, random);
  const read = form === 'text' ? 'code.charCodeAt(p++)' : 'code[p++]';
  const cases = opcodes.map(
    ({ number, code }) => `    case ${number}: ${/^return/.test(code) ? code : `${code} break;`}`,
  );
  const machine = `function run(x0, x1) {
  var r = [x0, x1, 0, 0, 0, 0, 0, 0], p = 0, a, x, y, t;
  for (;;) switch (a = ${read}, t = a, a = ${read}, t) {
${cases.join('\n').replaceAll('P(p++)', read)}
  }
}`;
  const layer = layerOf(instructions);
  return {
    bytes,
    rounds,
    script: (args) => `${KEPT[form](bytes)}\n${machine}\nrun(${args.join()})`,
    answer: (args) => runAll(layer, args),
    world: () => ({ code: HELD[form]?.(bytes) ?? bytes }),
    layer,
  };
}

function layerOf(instructions) {
  const made = new Map();
  const stepOf = (at) => {
    const { name, size, text, operands } = instructions.get(at);
    const [a, b, c] = operands;
    const target = (operands.at(-3) << 16) | (operands.at(-2) << 8) | operands.at(-1);
    if (name === 'set') return (r) => ((r[a] = target), { next: at + size });
    if (name === 'jump') return () => ({ next: target });
    if (name === 'loop') return (r) => ({ next: --r[a] > 0 ? target : at + size });
    if (name === 'end') return (r) => ({ returns: r[a] });
    const does = new Function('r', `const x = r[${b}], y = r[${c}]; r[${a}] = ${text};`);
    return (r) => (does(r), { next: at + size });
  };
  const begin = ([x, y]) => [x, y, 0, 0, 0, 0, 0, 0];
  const step = (at, r) => {
    if (!made.has(at)) made.set(at, stepOf(at));
    return made.get(at)(r);
  };
  // A few rounds show every instruction that runs, and millions of them would show the same.
  const shortened = (at, r) => {
    const done = step(at, r);
    if (instructions.get(at).name === 'set') r[REGISTERS] = Math.min(r[REGISTERS], SHOWN);
    return done;
  };
  return {
    instructions,
    begin,
    step,
    walk: (args) => ({
      ...walk({ instructions, begin, step: shortened }, args),
      returns: runAll({ begin, step }, args),
    }),
  };
}

// The result, without keeping what the registers held.
function runAll({ begin, step }, args) {
  const r = begin(args);
  for (let at = 0; ;) {
    const done = step(at, r);
    if ('returns' in done) return done.returns;
    at = done.next;
  }
}
