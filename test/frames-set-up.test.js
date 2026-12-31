// A function of the program works on an object that the interpreter keeps for it. `makeFn()` gives a function that puts
// the arguments, an empty stack and the address in there and runs the interpreter again, so no instruction says what
// that run finds when it begins.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const PICKS = {
  'a list of functions': (all) =>
    `static H = [${all.map((b) => `(f) => { ${b} }`)}]; run() { const f = this; while (!f.out) VM.H[C[f.ip++]](f); return f.out[0]; }`,
  'a switch': (all) =>
    `run() { const f = this; while (!f.out) switch (C[f.ip++]) { ${all.map((b, n) => `case ${n}: { ${b} break; }`).join(' ')} } return f.out[0]; }`,
  questions: (all) =>
    `run() { const f = this; while (!f.out) { const op = C[f.ip++]; ${all.map((b, n) => `if (op === ${n}) { ${b} }`).join(' else ')} } return f.out[0]; }`,
};
const two = (x) => `const b = f.s.pop(), a = f.s.pop(); f.s.push(a ${x} b);`;
const EACH = 'const n = C[f.ip++], l = []; for (let i = n - 1; i >= 0; i--) l[i] = f.s.pop();';
const handlers = (take = EACH) => [
  '',
  'f.s.push(f.args[C[f.ip++]]);',
  'f.s.push(C[f.ip++]);',
  two('+'),
  two('*'),
  'f.out = [f.s.pop()];',
  'f.s.push(new VM(C[f.ip++], f).makeFn());',
  `${take} f.s.push(f.s.pop().apply(undefined, l));`,
  'f.defs[C[f.ip++]] = { value: f.s.pop() };',
  'f.s.push(f.defs[C[f.ip++]].value);',
  'f.s.push(f.up.defs[C[f.ip++]].value);',
  two('<'),
  'const to = C[f.ip++]; if (!f.s.pop()) f.ip = to;',
  'f.s.push(++f.times);',
];
const BEGIN = 'me.args = arguments; me.ip = me.at; me.s = []; me.defs = []; me.out = undefined;';
const MADE = 'this.at = at; this.up = up; this.times = 0;';
const FRAMES = {
  'made ready by its constructor': [
    `${MADE} this.ip = at; this.s = []; this.defs = []; this.out = undefined; this.args = [];`,
    `const me = this; return function () { ${BEGIN} return me.run(); };`,
  ],
  'made ready when it is called': [MADE, `const me = this; return function () { ${BEGIN} return me.run(); };`],
  'with a function that is kept': [
    `${MADE} this.fn = null;`,
    `const me = this; return me.fn || (me.fn = function () { ${BEGIN} return me.run(); });`,
  ],
  'new for each call': [
    MADE,
    `const { at, up } = this; return function () { const me = new VM(at, up); ${BEGIN} return me.run(); };`,
  ],
  'put back afterwards': [
    `${MADE} this.args = []; this.ip = at; this.s = []; this.defs = []; this.out = undefined;`,
    `const me = this; return function () { const was = [me.args, me.ip, me.s, me.defs, me.out]; ${BEGIN}
      try { return me.run(); } finally { [me.args, me.ip, me.s, me.defs, me.out] = was; } };`,
  ],
};
// f(a, b) = g(a) + g(b), and g begins at 18
const MAIN = [6, 18, 8, 0, 9, 0, 1, 0, 7, 1, 9, 0, 1, 1, 7, 1, 3, 5];
const TWICE = [...MAIN, 1, 0, 2, 3, 4, 2, 1, 3, 5]; // g(n) = n * 3 + 1
const COUNTS = [...MAIN, 1, 0, 2, 3, 4, 13, 3, 5]; // g(n) = n * 3 + how often it was called
// g(n) = n < 1 ? 1 : g(n + -1) * n + n: it needs its argument again behind the call
const AGAIN = [...MAIN, 1, 0, 2, 1, 11, 12, 28, 2, 1, 5, 10, 0, 1, 0, 2, -1, 3, 7, 1, 1, 0, 4, 1, 0, 3, 5];
const scriptOf = (pick, [made, fn], program, take) => `const C = [${program}];
  class VM { constructor(at, up) { ${made} } makeFn() { ${fn} } ${pick(handlers(take))} }
  const main = new VM(0, null).makeFn();`;
const INPUTS = [[0, 0], [1, 3], [4, 2], [2, 0], [3, 6]]; // prettier-ignore

async function readOf(source) {
  const [records] = await traceOf(`${source} main(3, 2)`);
  const choice = await chooseVm(records, resultOf);
  const { chosen } = choice;
  const { code } = chosen ? decompile(chosen.lifted, chosen.explained) : { code: '' };
  const own = vm.runInNewContext(`${source} (a, b) => main(a, b)`);
  // The frame that the outermost call works on is what the program takes.
  const program = chosen && vm.runInNewContext(`(${code})`);
  const gives = (a, b) => program({ args: [a, b], s: [], defs: [{}, {}, {}], times: 0, id: 0, U: 0, scope: { k: 2 } });
  return { reading: readingOf(choice), code, trial: chosen?.trial, gives, own, takes: program?.length };
}

for (const [how, frame] of Object.entries(FRAMES))
  for (const [kind, pick] of Object.entries(PICKS)) {
    test(`a frame ${how}: ${kind}`, { skip }, async () => {
      const { reading, code, trial, gives, own } = await readOf(scriptOf(pick, frame, TWICE));
      assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
      assert.equal(trial.stayed, trial.tried);
      assert.match(code, /const f18 = function/);
      for (const input of INPUTS) assert.equal(gives(...input), own(...input), `${input}\n${code}`);
    });
    // In a frame that is not put back, a call spoils what the one around it still needs, and what the frame counts is
    // there in the next call. Then it is no frame of its own for each call, and nothing may say so.
    for (const [what, program] of Object.entries({ 'that counts its calls': COUNTS, 'that calls itself': AGAIN }))
      test(`a function ${what}, its frame ${how}: ${kind}`, { skip }, async () => {
        const { reading, code, gives, own } = await readOf(scriptOf(pick, frame, program));
        const isOwn = /^(new|put back)/.test(how) && program === AGAIN;
        if (isOwn) assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
        else if (!/^(checked|fits|assumed)$/.test(reading.state)) return;
        for (const input of INPUTS) assert.equal(gives(...input), own(...input), `${input}\n${code}`);
      });
  }

// What interpreters do besides: blocks of the program in a table, a flag that ends the loop, variables that a block
// takes over from the one around it, a block that runs at once, and a list in a variable of the handler as well.
const AT = {
  twice: [0, 18],
  once: [0, 11],
  atOnce: [0, 3],
  takesOver: [0, 13],
  takesTwice: [0, 18],
  late: [0, 23],
  keeps: [0, 18],
  deep: [0, 10, 16],
  scope: [0, 6],
};
const BLOCKS = {
  twice: [6, 1, 8, 0, 9, 0, 1, 0, 7, 1, 9, 0, 1, 1, 7, 1, 3, 5, 1, 0, 2, 3, 4, 2, 1, 3, 5],
  once: [6, 1, 8, 0, 9, 0, 1, 0, 7, 1, 5, 1, 0, 2, 3, 4, 2, 1, 3, 5],
  atOnce: [11, 1, 5, 10, 0, 2, 3, 4, 10, 1, 3, 5], // block 1 takes the arguments of block 0
  takesOver: [1, 1, 8, 1, 6, 1, 8, 0, 9, 0, 7, 0, 5, 9, 2, 2, 3, 4, 5], // d1 = b; g = () => d1 * 3; g()
  takesTwice: [1, 1, 8, 1, 6, 1, 8, 0, 9, 0, 7, 0, 9, 0, 7, 0, 3, 5, 9, 2, 2, 3, 4, 5],
  // g(n) = (d0 = n) * 3 + d0
  keeps: [6, 1, 8, 0, 9, 0, 1, 0, 7, 1, 9, 0, 1, 1, 7, 1, 3, 5, 1, 0, 8, 0, 9, 0, 2, 3, 4, 9, 0, 3, 5],
  late: [1, 1, 8, 1, 6, 1, 8, 0, 9, 0, 7, 0, 1, 0, 8, 1, 9, 0, 7, 0, 3, 5, 0, 9, 2, 2, 3, 4, 5], // d1 = a in between
};
// g(a) + b, where g(n) = (() => n * 3)() + 1
BLOCKS.deep = [6, 1, 1, 0, 7, 1, 1, 1, 3, 5, 11, 2, 2, 1, 3, 5, 10, 0, 2, 3, 4, 5];
BLOCKS.scope = [11, 1, 1, 1, 3, 5, 10, 0, 12, 4, 5]; // (() => a * scope.k)() + b
const KEEPS = 'me.defs = []; for (let i = 0; i < 2; i++) me.defs[i] = { value: undefined };';
const PLAIN = {
  program: 'twice',
  sets: 'this.at = at; this.up = up; this.scope = undefined;',
  child: 'return new VM(AT[id], this);',
  defs: KEEPS,
  begin: 'me.out = undefined;',
  goes: '!f.out',
  out: 'f.out = [f.s.pop()];',
  puts: 'f.defs[C[f.ip++]].value = f.s.pop();',
};
const TABLE = {
  sets: 'this.id = at; this.at = T[at][0]; this.up = up; this.scope = undefined;',
  child: 'if (T[id][1] !== this.id) throw id; return new VM(id, this);',
};
const FLAG = { begin: 'me.out = undefined; me.U = 0;', goes: 'f.U < 1', out: 'f.out = [f.s.pop()]; f.U++;' };
const OVER = { program: 'takesOver', defs: `${KEEPS} if (me.up) me.defs[2] = me.up.defs[1];` };
const LISTED = {
  program: 'takesOver',
  sets: `${PLAIN.sets} this.own = []; if (up) for (let i = 0; i < 1; i++) this.own.push([2, up.defs[1]]);`,
  defs: `${KEEPS} for (let i = 0; i < me.own.length; i++) me.defs[me.own[i][0]] = me.own[i][1];`,
};
const KEPT = { kept: 'me.fn || (me.fn = ' };
const SCOPE = {
  program: 'scope',
  before: 'const W = { k: 2 };',
  sets: PLAIN.sets.replace('undefined', 'W'),
  begin: `${PLAIN.begin} me.scope = this ?? W;`,
};
const MORE = {
  'whose function is kept': KEPT,
  'that runs at once, its function kept': { ...KEPT, program: 'atOnce' },
  'in a block, with its address in a table': { ...TABLE, program: 'deep' },
  'that runs at once and works on an object': SCOPE,
  'that is called once': { program: 'once' },
  'that runs at once': { program: 'atOnce' },
  'with its address in a table': TABLE,
  'with its address in a table, called once': { ...TABLE, program: 'once' },
  'that ends by a flag': FLAG,
  'that takes over a variable': OVER,
  'that takes over a variable twice': { ...OVER, program: 'takesTwice' },
  'that takes over a variable which changes': { ...OVER, program: 'late' },
  'that takes over a list of variables': LISTED,
  'that takes over a list, with a table and a flag': { ...LISTED, ...FLAG, sets: `${TABLE.sets}${LISTED.sets.slice(PLAIN.sets.length)}`, child: TABLE.child }, // prettier-ignore
  'whose variables have two names': {
    program: 'keeps',
    names: 'const d = f.defs;',
    puts: 'd[C[f.ip++]].value = f.s.pop();',
  },
};
const blocksOf = (pick, more) => {
  const {
    program,
    sets,
    child,
    defs,
    begin,
    goes,
    out,
    puts,
    names = '',
    kept = '',
    before = '',
  } = { ...PLAIN, ...more };
  const all = [
    ...['', 'f.s.push(f.args[C[f.ip++]]);', 'f.s.push(C[f.ip++]);', two('+'), two('*'), out],
    ...['f.s.push(f.child(C[f.ip++]).makeFn());', `${EACH} f.s.push(f.s.pop().apply(undefined, l));`, puts],
    ...['f.s.push(f.defs[C[f.ip++]].value);', 'f.s.push(f.up.args[C[f.ip++]]);'],
    'f.s.push(f.child(C[f.ip++]).makeFn().apply(f.scope));',
    'f.s.push(f.scope.k);',
  ].map((body) => (body === puts ? `${names} ${body}` : body));
  return `${before} const C = [${BLOCKS[program]}], AT = [${AT[program]}], T = [${AT[program].map((at, n) => `[${at}, ${n - 1}]`)}];
    class VM { constructor(at, up) { ${sets} } child(id) { ${child} }
      makeFn() { const me = this; return ${kept}function () { me.args = arguments; me.ip = me.at; me.s = []; ${defs} ${begin} return me.run(); }${kept && ')'}; }
      ${pick(all).replace('!f.out', goes)} }
    const main = new VM(0, null).makeFn();`;
};
const isSame = ({ gives, own, code }) => {
  for (const input of INPUTS) assert.equal(gives(...input), own(...input), `${input}\n${code}`);
};
// The same where the loop has no variable for its memory. A list of functions needs one.
const onThis = (pick) => (all) =>
  pick(all).replace('const f = this;', '').replace(/\bf(?=\.)/g, 'this'); // prettier-ignore
const WRITTEN = {
  ...PICKS,
  'a switch on `this`': onThis(PICKS['a switch']),
  'questions about `this`': onThis(PICKS.questions),
};
for (const [what, more] of Object.entries(MORE))
  for (const [kind, pick] of Object.entries(WRITTEN))
    test(`a block ${what}: ${kind}`, { skip }, async () => {
      const read = await readOf(blocksOf(pick, more));
      assert.match(read.reading.state, /^(checked|assumed)$/, `${read.reading.why}\n${read.code}`);
      assert.equal(read.trial.stayed, read.trial.tried);
      // A table of the interpreter is an argument of its own, and without a variable each list of the frame is one.
      if (read.takes === 1 && kind in PICKS) isSame(read);
    });

// The block keeps the variable that was there when it was made, and by the time of the call another one lies there.
for (const [kind, pick] of Object.entries(PICKS))
  test(`a block that keeps a variable which is replaced: ${kind}`, { skip }, async () => {
    const puts = 'f.defs[C[f.ip++]] = { value: f.s.pop() };';
    const read = await readOf(blocksOf(pick, { ...LISTED, program: 'late', puts }));
    if (/^(checked|fits|assumed)$/.test(read.reading.state)) isSame(read);
  });
