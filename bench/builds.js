// The same small program (FNV-1a of a text) in interpreters that are built in different ways. bench/forms.js changes
// how a handler is picked, but always has one loop that reads a list of numbers. Here that is what changes: how the
// program is kept, what leads from one instruction to the next, and where the values are. What fails here is a kind of
// interpreter that the decompiler does not expect.
const BASIS = 2166136261;
const PRIME = 16777619;

// Opcodes of the ones that have some: 0 letter and xor, 1 multiply, 2 again if there are letters, 3 end
const STEPS = `const step = [
  (m) => { m.hash ^= m.input.charCodeAt(m.at++); },
  (m, by) => { m.hash = Math.imul(m.hash, by); },
  (m, to) => { if (m.at < m.input.length) m.next = to; },
  (m) => { m.result = m.hash >>> 0; m.next = null; },
];
const m = { input, hash: ${BASIS}, at: 0, next: 0, result: 0 };`;

const BUILDS = {
  // The usual one, to compare with
  'a list and a loop': `${STEPS}
  const code = [0, 0, 1, ${PRIME}, 2, 0, 3, 0];
  while (m.next !== null) { const p = m.next; m.next += 2; step[code[p]](m, code[p + 1]); }
  return m.result;`,

  // No list and no position: a tree that a function walks by calling itself
  'a tree': `
  const more = ['both',
    ['set', 'h', ['times', ['xor', ['get', 'h'], ['letter', ['get', 'i']]], ['num', ${PRIME}]]],
    ['set', 'i', ['add', ['get', 'i'], ['num', 1]]]];
  const begin = ['both', ['set', 'h', ['num', ${BASIS}]], ['set', 'i', ['num', 0]]];
  const tree = ['both', begin, ['both', more, ['both', ['while', ['less', ['get', 'i'], ['size']], more], ['whole', ['get', 'h']]]]];
  const names = {};
  const walk = ([kind, a, b]) => {
    switch (kind) {
      case 'num': return a;
      case 'get': return names[a];
      case 'set': return (names[a] = walk(b));
      case 'both': walk(a); return walk(b);
      case 'size': return input.length;
      case 'letter': return input.charCodeAt(walk(a));
      case 'xor': return walk(a) ^ walk(b);
      case 'add': return walk(a) + walk(b);
      case 'times': return Math.imul(walk(a), walk(b));
      case 'less': return walk(a) < walk(b);
      case 'whole': return walk(a) >>> 0;
      case 'while': while (walk(a)) walk(b); return 0;
    }
  };
  return walk(tree);`,

  // Each instruction is an object that holds the next one
  'linked instructions': `${STEPS}
  const end = { does: 3, with: 0, then: null };
  const again = { does: 2, with: null, then: end };
  const times = { does: 1, with: ${PRIME}, then: again };
  const first = { does: 0, with: 0, then: times };
  again.with = first;
  for (let one = first; one; one = m.next) { m.next = one.then; step[one.does](m, one.with); }
  return m.result;`,

  // The program is read once and becomes functions that hold their operands and the next function
  'woven functions': `
  const m = { hash: ${BASIS}, at: 0 };
  const loop = { go: null };
  const letter = (then) => () => { m.hash ^= input.charCodeAt(m.at++); return then(); };
  const times = (by, then) => () => { m.hash = Math.imul(m.hash, by); return then(); };
  const again = (to, then) => () => (m.at < input.length ? to.go() : then());
  const end = () => () => m.hash >>> 0;
  const make = [(p) => letter(p()), (p, by) => times(by, p()), (p) => again(loop, p()), () => end()];
  const code = [[0], [1, ${PRIME}], [2], [3]];
  const weave = (n) => make[code[n][0]](() => weave(n + 1), code[n][1]);
  loop.go = weave(0);
  return loop.go();`,

  // No loop: every instruction is a call of the same function by itself
  'a function that calls itself': `${STEPS}
  const code = [0, 0, 1, ${PRIME}, 2, 0, 3, 0];
  const run = (p) => { if (p === null) return m.result; m.next = p + 2; step[code[p]](m, code[p + 1]); return run(m.next); };
  return run(0);`,

  // Every instruction names its successor, so neighbours in the list have nothing to do with each other
  'names in place of positions': `${STEPS}
  const code = { q7: [0, 0, 'b2'], b2: [1, ${PRIME}, 'zz'], zz: [2, 'q7', 'k'], k: [3, 0, ''] };
  m.next = 'q7';
  while (m.next !== null) { const [does, by, then] = code[m.next]; m.next = then; step[does](m, by); }
  return m.result;`,

  // A handler ends by throwing the place of the next one
  'thrown positions': `${STEPS}
  const code = [0, 0, 1, ${PRIME}, 2, 0, 3, 0];
  for (let p = 0; p !== null; ) {
    try { m.next = p + 2; step[code[p]](m, code[p + 1]); throw m.next; } catch (next) { p = next; }
  }
  return m.result;`,

  // The program is a generator that is asked for one instruction after another
  'a generator': `${STEPS}
  const code = [0, 0, 1, ${PRIME}, 2, 0, 3, 0];
  function* fetch() { while (m.next !== null) { const p = m.next; m.next += 2; yield [code[p], code[p + 1]]; } }
  for (const [does, by] of fetch()) step[does](m, by);
  return m.result;`,

  // Program, registers and position are bytes of one memory
  'one memory of bytes': `
  const memory = new DataView(new ArrayBuffer(64)), code = [0, 0, 1, ${PRIME}, 2, 0, 3, 0];
  code.forEach((n, i) => memory.setUint32(i * 4, n, true));
  const HASH = 32, AT = 36, PLACE = 40;
  memory.setUint32(HASH, ${BASIS}, true);
  for (;;) {
    const p = memory.getUint32(PLACE, true), by = memory.getUint32(p + 4, true);
    memory.setUint32(PLACE, p + 8, true);
    const hash = memory.getInt32(HASH, true), at = memory.getUint32(AT, true);
    switch (memory.getUint32(p, true)) {
      case 0: memory.setInt32(HASH, hash ^ input.charCodeAt(at), true); memory.setUint32(AT, at + 1, true); break;
      case 1: memory.setInt32(HASH, Math.imul(hash, by), true); break;
      case 2: if (at < input.length) memory.setUint32(PLACE, by, true); break;
      case 3: return hash >>> 0;
    }
  }`,

  // Several fields of an instruction in one number
  'fields of bits': `${STEPS}
  const code = [0, 1 | (${PRIME} << 2), 2, 3];
  while (m.next !== null) { const word = code[m.next++]; step[word & 3](m, word >>> 2); }
  return m.result;`,

  // The program is text that becomes code one instruction at a time
  'instructions as text': `
  const m = { input, hash: ${BASIS}, at: 0, next: 0, result: 0 };
  const code = ['m.hash ^= m.input.charCodeAt(m.at++)', 'm.hash = Math.imul(m.hash, ${PRIME})',
    'if (m.at < m.input.length) m.next = 0', 'm.result = m.hash >>> 0; m.next = null'];
  while (m.next !== null) new Function('m', code[m.next++])(m);
  return m.result;`,

  // The next opcode can only be read with a number that the instruction before has left
  'a key from the step before': `${STEPS}
  const code = [0 ^ 5, 0, 1 ^ 9, ${PRIME}, 2 ^ 14, 0, 3 ^ 3, 0], keys = [9, 14, 3, 0];
  let key = 5;
  while (m.next !== null) {
    const p = m.next, does = code[p] ^ key;
    m.next += 2;
    key = keys[does];
    step[does](m, code[p + 1]);
    if (m.next === 0) key = 5;
  }
  return m.result;`,

  // Two programs take turns in one loop, and only one of them makes the result
  'two programs in turn': `${STEPS}
  const code = [0, 0, 1, ${PRIME}, 2, 0, 3, 0], other = [0, 1, 0, 2, 1, 0];
  let q = 0, noise = 1;
  while (m.next !== null) {
    const p = m.next;
    m.next += 2;
    step[code[p]](m, code[p + 1]);
    if (other[q]) noise = (noise * 5 + other[q]) & 1023;
    q = (q + 1) % 6;
  }
  return m.result;`,
};

export const buildNames = Object.keys(BUILDS);

/** The script that runs the program in an interpreter of this kind. Its answer is formAnswer() of bench/forms.js. */
export const buildOf = (name, input) => `function run(input) {${BUILDS[name]}
}
run(${JSON.stringify(input)});`;
