// The inner machine of the blind VM. Its interpreter is a program of the outer machine, so what a page runs is a
// machine that runs a machine. It is built differently on purpose: four letters for each instruction, an opcode that
// depends on where the instruction stands and on a salt that the program itself changes, and a tree of comparisons
// in place of a table of handlers.
import { randomFrom } from './random.js';

const FIRST_LETTER = 35;
const JUMPS = new Set(['jump', 'jumpfalse', 'jumptrue', 'return']);

// What each instruction does, in the language of frontend.js. `w` is the number made of the last two letters.
export const DOES = {
  add: 'r[a] = r[b] + r[c];',
  sub: 'r[a] = r[b] - r[c];',
  mul: 'r[a] = r[b] * r[c];',
  div: 'r[a] = r[b] / r[c];',
  mod: 'r[a] = r[b] % r[c];',
  xor: 'r[a] = r[b] ^ r[c];',
  and: 'r[a] = r[b] & r[c];',
  or: 'r[a] = r[b] | r[c];',
  shl: 'r[a] = r[b] << r[c];',
  sar: 'r[a] = r[b] >> r[c];',
  shr: 'r[a] = r[b] >>> r[c];',
  lt: 'r[a] = r[b] < r[c];',
  le: 'r[a] = r[b] <= r[c];',
  gt: 'r[a] = r[b] > r[c];',
  ge: 'r[a] = r[b] >= r[c];',
  eq: 'r[a] = r[b] === r[c];',
  ne: 'r[a] = r[b] !== r[c];',
  neg: 'r[a] = -r[b];',
  not: 'r[a] = !r[b];',
  inv: 'r[a] = ~r[b];',
  type: 'r[a] = typeof r[b];',
  move: 'r[a] = r[b];',
  get: 'r[a] = r[b][r[c]];',
  set: 'r[a][r[b]] = r[c];',
  push: 'r[a].push(r[b]);',
  array: 'r[a] = [];',
  object: 'r[a] = {};',
  constant: 'r[a] = pool[w];',
  global: 'r[a] = globalThis[pool[w]];',
  argument: 'r[a] = given[w];',
  jump: 'pc = w;',
  jumpfalse: 'if (!r[a]) { pc = w; }',
  jumptrue: 'if (r[a]) { pc = w; }',
  return: 'return r[a];',
  local: 'r[a] = inner(program, pool, w, r[0]);',
  give: 'r[0] = r[a];',
  owner: 'r[1] = r[a];',
  call: 'r[a] = r[b].apply(r[1], r[c]);',
  salt: 'salt = salt ^ b;',
};

/** Which letters of an instruction name what. The fields of frontend.js go to a, b and c in this order. */
function lettersOf({ op, d, a, b, c }) {
  if (['set', 'push'].includes(op)) return [a, b, c ?? 0];
  if (['return', 'jumpfalse', 'jumptrue', 'give', 'owner'].includes(op)) return [a, 0, 0];
  if (op === 'jump') return [0, 0, 0];
  return [d, a ?? 0, b ?? 0];
}

export function buildInner(functions, seed) {
  const random = randomFrom(seed);
  const pool = [];
  const listing = [];
  const numbers = random.shuffled(Array.from({ length: 64 }, (_, number) => number));
  const opcodes = Object.fromEntries(Object.keys(DOES).map((op) => [op, numbers.pop()]));
  const turns = Array.from({ length: 4 }, () => [random.next() | 1, random.below(64)].map((number) => number % 4096));
  const firstSalt = random.below(64);
  let text = '';
  let salt = firstSalt;

  const constant = (held) => {
    const at = pool.findIndex((other) => Object.is(other, held));
    return at >= 0 ? at : pool.push(held) - 1;
  };
  // The call of the outer language takes three registers and the target; here it is told in more than one
  // instruction.
  const lower = (one) => {
    if (one.op === 'local')
      return [
        { op: 'give', a: one.b },
        { ...one, a: 0, b: 0 },
      ];
    if (one.op === 'call')
      return [
        { op: 'owner', a: one.b },
        { op: 'call', d: one.d, a: one.a, b: one.c },
      ];
    if (['number', 'text', 'word'].includes(one.op))
      return [{ ...one, op: 'constant', wide: constant(one.number ?? one.text ?? one.word) }];
    if (one.op === 'global') return [{ ...one, wide: constant(one.text) }];
    if (one.op === 'argument') return [{ ...one, wide: one.index }];
    return [one];
  };

  const places = new Map();
  const rows = [];
  for (const one of functions) {
    places.set(one.name, rows.length);
    const registers = random.shuffled(Array.from({ length: 62 }, (_, number) => number + 2)).slice(0, one.registers);
    let salted = 0;
    const lowered = one.code.flatMap((instruction) =>
      instruction.label === undefined ? lower(instruction) : [instruction],
    );
    for (const [index, instruction] of lowered.entries()) {
      if (instruction.label !== undefined) {
        if (salted) rows.push({ op: 'salt', letters: [0, salted, 0] });
        salted = 0;
        places.set(`${one.name}:${instruction.label}`, rows.length);
        continue;
      }
      const ends = JUMPS.has(instruction.op) || instruction.op === 'local';
      if (salted && ends) {
        rows.push({ op: 'salt', letters: [0, salted, 0] });
        salted = 0;
      } else if (!salted && !ends && index % 7 === 3) {
        salted = 1 + random.below(63);
        rows.push({ op: 'salt', letters: [0, salted, 0] });
      }
      const letters = lettersOf(instruction).map((register, at) => {
        const unused = { jump: 3, return: 1, give: 1, owner: 1 }[instruction.op] ?? 3;
        return at < unused && instruction.op !== 'jump' ? (registers[register] ?? 0) : 0;
      });
      const to = instruction.name ?? (instruction.to === undefined ? undefined : `${one.name}:${instruction.to}`);
      rows.push({ op: instruction.op, letters, wide: instruction.wide, to, function: one.name });
    }
  }

  const lock = (at, field, plain) => {
    const [multiply, add] = turns[field];
    return String.fromCharCode(FIRST_LETTER + (plain ^ ((at * multiply + add) & 63)));
  };
  rows.forEach((row, at) => {
    const wide = row.to === undefined ? row.wide : places.get(row.to);
    const [a, b, c] = wide === undefined ? row.letters : [row.letters[0], wide >> 6, wide & 63];
    text += lock(at, 0, opcodes[row.op] ^ salt) + lock(at, 1, a) + lock(at, 2, b) + lock(at, 3, c);
    listing.push({ at, op: row.op, function: row.function, number: opcodes[row.op], a, b, c, wide });
    if (row.op === 'salt') salt ^= b;
    // A call starts its function with the salt of the beginning.
    if (row.op === 'return') salt = firstSalt;
  });

  const interpreter = interpreterSource(opcodes, turns, firstSalt);
  const source =
    `function main(first, second) {\n  return inner(${JSON.stringify(text)}, ${literal(pool)}, 0, [first, second]);\n}\n` +
    interpreter;
  return { source, truth: { listing, opcodes, pool, text } };
}

const literal = (pool) =>
  `[${pool.map((held) => (held === undefined ? 'undefined' : JSON.stringify(held))).join(', ')}]`;

function interpreterSource(opcodes, turns, firstSalt) {
  const sorted = Object.entries(opcodes).sort(([, one], [, other]) => one - other);
  const tree = (leaves) => {
    if (leaves.length === 1) return DOES[leaves[0][0]];
    const middle = leaves.length >> 1;
    return `if (op < ${leaves[middle][1]}) { ${tree(leaves.slice(0, middle))} } else { ${tree(leaves.slice(middle))} }`;
  };
  const letter = (field) => {
    const [multiply, add] = turns[field];
    return `(program.charCodeAt(pc * 4 + ${field}) - ${FIRST_LETTER}) ^ ((pc * ${multiply} + ${add}) & 63)`;
  };
  return `function inner(program, pool, entry, given) {
  let pc = entry;
  let salt = ${firstSalt};
  const r = [];
  while (true) {
    const op = (${letter(0)}) ^ salt;
    const a = ${letter(1)};
    const b = ${letter(2)};
    const c = ${letter(3)};
    const w = b * 64 + c;
    pc = pc + 1;
    ${tree(sorted)}
  }
}
`;
}
