// The same small program (FNV-1a of a text) behind different ways to pick the handler that runs next. Only the way of
// picking differs, so what fails here is that.
const BODIES = [
  's.push(C[p++])',
  's.push(s.pop() ^ s.pop())',
  's.push(Math.imul(s.pop(), s.pop()))',
  's.push(input.charCodeAt(i++))',
  'const t = C[p++]; if (i < input.length) p = t',
  's.push(s.pop() >>> 0)',
  'p = -1',
];
const [PUSH, XOR, MULTIPLY, LETTER, LOOP, UNSIGNED, END] = BODIES.keys();
const NAMES = ['push', 'xor', 'multiply', 'letter', 'loop', 'unsigned', 'end'];

// Numbers that belong to an instruction are given as they are, its own number goes through `coded`.
const program = (coded) => [
  ...[coded(PUSH, 0), 2166136261],
  ...[coded(LETTER, 2), coded(XOR, 3), coded(PUSH, 4), 16777619, coded(MULTIPLY, 6)],
  ...[coded(LOOP, 7), 2, coded(UNSIGNED, 9), coded(END, 10)],
];
const list = (write, [open, close] = '[]') => `${open}${BODIES.map(write).join(', ')}${close}`;
const inObject = (write) => list(write, '{}');
const plain = `const H = ${list((body) => `() => { ${body}; }`)}`;
const spread = (n) => n * 37 + 11;
const keyAt = (at) => (at * 31 + 7) & 255;

const FORMS = {
  list: { setup: plain, step: 'H[C[p++]]()' },
  switch: { step: `switch (C[p++]) { ${BODIES.map((body, n) => `case ${n}: { ${body}; break; }`).join(' ')} }` },
  comparisons: {
    step: `const n = C[p++]; ${BODIES.map((body, n) => `if (n === ${n}) { ${body}; }`).join(' else ')}`,
  },
  'object-numbers': {
    setup: `const H = ${inObject((body, n) => `${spread(n)}: () => { ${body}; }`)}`,
    step: 'H[C[p++]]()',
    coded: spread,
  },
  'object-names': {
    setup: `const H = ${inObject((body, n) => `${NAMES[n]}: () => { ${body}; }`)}`,
    step: 'H[C[p++]]()',
    coded: (n) => NAMES[n],
  },
  'computed-key': {
    setup: `const H = ${inObject((body, n) => `h${n}: () => { ${body}; }`)}`,
    step: "H['h' + C[p++]]()",
  },
  box: { setup: `const H = ${list((body) => `{ used: 0, run: () => { ${body}; } }`)}`, step: 'H[C[p++]].run()' },
  classes: {
    setup: `const H = ${list((body, n) => `new (class K${n} { exec() { ${body}; } })()`)}`,
    step: 'H[C[p++]].exec()',
  },
  prototype: {
    setup: `class M { ${BODIES.map((body, n) => `h${n}() { ${body}; }`).join(' ')} } const m = new M()`,
    step: "m['h' + C[p++]]()",
  },
  closures: {
    setup: `const make = (g, k) => () => g(k); const H = ${list((body, n) => `make((k) => { ${body}; }, ${n})`)}`,
    step: 'H[C[p++]]()',
  },
  map: { setup: `const H = new Map(${list((body, n) => `[${n}, () => { ${body}; }]`)})`, step: 'H.get(C[p++])()' },
  bound: { setup: `const H = ${list((body) => `function () { ${body}; }.bind(null)`)}`, step: 'H[C[p++]]()' },
  'reflect-apply': { setup: plain, step: 'Reflect.apply(H[C[p++]], null, [])' },
  'two-tables': {
    setup: `${plain.replace('H =', 'all =')}; const H = [all.slice(0, 4), all.slice(4)]`,
    step: 'const n = C[p++]; H[n >> 2][n & 3]()',
  },
  'key-by-place': {
    setup: plain,
    step: 'const at = p++; H[C[at] ^ ((at * 31 + 7) & 255)]()',
    coded: (n, at) => n ^ keyAt(at),
  },
  'gives-the-next': {
    setup: `const H = ${list((body) => `() => { ${body}; return p < 0 ? null : H[C[p++]]; }`)}; let h = H[C[p++]]`,
    step: 'if (!h) break; h = h()',
  },
};

export const formNames = Object.keys(FORMS);

/** The script that runs the program behind this way of picking. */
export function formOf(name, input) {
  const { setup = '', step, coded = (n) => n } = FORMS[name];
  return `function run(input) {
  const C = ${JSON.stringify(program(coded))}, s = [];
  let p = 0, i = 0;
  ${setup};
  while (p >= 0) { ${step}; }
  return s.pop();
}
run(${JSON.stringify(input)});`;
}

/** What the program gives, without any VM. The input has at least one letter. */
export function formAnswer(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
  return hash >>> 0;
}
