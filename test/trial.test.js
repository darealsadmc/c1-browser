// A decompiled program and its script are tried with the same inputs that nobody recorded. Each VM here is small, and
// it is known for each what has to come out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { traceOf } from '../src/step-traces.js';
import { changesFor, comparedIn } from '../src/trial-inputs.js';
import { programOf, vmOf, wronglyRead } from './analysis.js';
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
// The reading of a script: what the trial found, in numbers and words
const tried = async (source) => (await vmOf((await traceOf(source))[0], { which: 1 })).reading;
const CHECKED = vm({ program: PROGRAM, call: '(5)' });
/** All other inputs that were tried gave the same, and enough of them did. */
function agrees(said) {
  assert.equal(said.state, 'checked', JSON.stringify(said));
  assert.equal(said.trial.same, said.trial.tried);
}
/** None gave something else, and some gave the same. */
function neverDiffers(said) {
  assert.match(said.state, /^(checked|fits)$/, JSON.stringify(said));
  assert.ok(said.trial.same > 0);
}
const whyUnchanged = (said, name) => said.unchanged.find((one) => one.startsWith(`${name}: `));

test('a right program agrees with its script for every other input', { skip }, async () => {
  const said = await tried(CHECKED);
  agrees(said);
  assert.ok(said.trial.tried > 20);
  assert.ok(said.trial.answers > 20, `${said.trial.answers} different answers`);
  assert.deepEqual(await tried(CHECKED), said, 'the same inputs each time');
});

const NO_SIGN = (code) => code.replace(/\breturn (.+);/, 'return ($1) < 0 ? 1 : ($1);');
test('a program that is wrong for one kind of value is found, with the smallest input', { skip }, async () => {
  // Right as long as the result has no sign, as a formula is that was only seen with such numbers.
  const { reading } = await wronglyRead(CHECKED, NO_SIGN);
  assert.equal(reading.state, 'differs', JSON.stringify(reading));
  assert.match(reading.differs, /^with argument 1 = -?\d+ the script gives -\d+, and the program 1$/);
});

test('a program that goes round for ever where the script gives something is wrong', { skip }, async () => {
  const endless = 'let k = 0;\n  while (($1) < 0) {\n    $turn();\n    k += 1;\n  }\n  return $1;';
  const { reading } = await wronglyRead(CHECKED, (code) => code.replace(/\breturn (.+);/, endless));
  assert.equal(reading.state, 'differs', JSON.stringify(reading));
  assert.match(reading.differs, /and the program no end$/);
});

test('an input that the program does not use, and that matters, is a difference', { skip }, async () => {
  // The recorded input is worked into the program.
  const { reading } = await wronglyRead(CHECKED, (code) => code.replace('{', '{ v = 5;'));
  assert.equal(reading.state, 'differs', JSON.stringify(reading));
  assert.match(reading.differs, /^with argument 1 = /);
});

test('an argument without an effect is named, and does not keep the others from counting', { skip }, async () => {
  const said = await tried(vm({ head: 'x, debug', program: PROGRAM, call: '(5, 0)' }));
  agrees(said);
  assert.match(whyUnchanged(said, 'argument 2'), /: changed \d+ times without effect$/);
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
  agrees(said);
});

test('an input that is refused before the VM begins says nothing about the program', { skip }, async () => {
  const before = `if (typeof x !== 'number') throw new TypeError('no number'); let r = x;`;
  const said = await tried(vm({ before, program: PROGRAM, call: '(5)' }));
  neverDiffers(said);
  assert.ok(said.trial.other > 0);
});

test('a value that is worked out before the VM begins is no trial, and the reason says so', { skip }, async () => {
  const said = await tried(vm({ before: 'let r = x * 2 + 1;', program: PROGRAM, call: '(5)' }));
  assert.match(said.why.join(), /does not come straight from an argument/);
  assert.equal(said.trial, undefined);
});

test('an entry of a table that was never read stops the program and is only counted', { skip }, async () => {
  const table = JSON.stringify(Array.from({ length: 256 }, (_, n) => (n * 167 + 13) & 255));
  const more = 'case 4: r = table[r & 255]; break;';
  const said = await tried(
    vm({ before: `const table = ${table}; let r = x;`, program: [0, 5, 4, 1, 9, 3, 0, 4, 3, 2], more, call: '(5)' }),
  );
  neverDiffers(said);
  assert.ok(said.trial.left > said.trial.same);
});

test('entries of a list and its length are inputs, and those that nobody read too', { skip }, async () => {
  const more = 'case 4: r = r + (x[c[p++]] | 0) | 0; break; case 5: r = r + x.length | 0; break;';
  const source = vm({ before: 'let r = 1;', program: [4, 0, 0, 5, 4, 2, 5, 0, 3, 2], more, call: '([7, 8, 9])' });
  const said = await tried(source);
  agrees(said);
});

test('an argument that only the program reads is an input', { skip }, async () => {
  const more = 'case 4: r = r + x | 0; break;';
  const said = await tried(vm({ before: 'let r = 1;', program: [0, 5, 4, 1, 9, 3, 0, 4, 4, 2], more, call: '(5)' }));
  agrees(said);
});

test('a list never says another length than it has', { skip }, async () => {
  const more = 'case 4: r = r + x[k] | 0; break; case 5: k++; if (k < n) p = c[p]; else p++; break;';
  const before = 'const n = x.length; let r = 1, k = 0;';
  const said = await tried(vm({ before, program: [0, 5, 4, 5, 0, 1, 9, 3, 2], more, call: '([7, 8, 9])' }));
  agrees(said);
});

const copying = (body) => `(function () { ${body} })(5, 6)`;
for (const [name, args] of [
  ['by slice', '[].slice.call(arguments)'],
  ['by slice from the second on', '[].slice.call(arguments, 1)'],
])
  test(`arguments that were copied into a list are inputs: ${name}`, { skip }, async () => {
    const own = vm({ head: 'a', before: 'let r = 1;', program: [0, 5, 4, 0, 1, 9, 3, 0, 4, 2], call: `(${args})`,
      more: 'case 4: r = r + a[c[p++]] | 0; break;' }); // prettier-ignore
    const said = await tried(copying(`return ${own};`));
    neverDiffers(said);
    agrees(said);
  });

// What is read as code is the program. Another one is another program, and says nothing about this one.
const WHERE = { head: 'x, start', before: 'p = start; let r = x;', call: '(5, 2)' };
test('the address where the program begins is no input', { skip }, async () => {
  const said = await tried(vm({ ...WHERE, program: [2, 2, ...PROGRAM] }));
  agrees(said);
  assert.match(whyUnchanged(said, 'argument 2'), /: it is the address where the program begins$/);
});

test('an address that is used as data too is named as not tried', { skip }, async () => {
  const more = 'case 4: r = r + start | 0; break;';
  const said = await tried(vm({ ...WHERE, more, program: [2, 2, 0, 5, 4, 1, 9, 3, 0, 4, 2] }));
  neverDiffers(said);
  assert.equal(said.state, 'fits');
  assert.match(whyUnchanged(said, 'argument 2'), /used as data too$/);
});

test('a key that the first opcode is made of is no input', { skip }, async () => {
  const source = `(function (x, key) {
    const c = ${JSON.stringify(PROGRAM.map((n) => n ^ 23))};
    let p = 0, r = x;
    const next = () => c[p++] ^ key;
    while (true) switch (next()) {
      case 0: r = r * 3 + next() | 0; break;
      case 1: r = r ^ next(); break;
      case 2: return r;
      case 3: r = r + 7 | 0; break;
    }
  })(5, 23)`;
  const said = await tried(source);
  neverDiffers(said);
  assert.match(whyUnchanged(said, 'argument 2'), /: the first opcode is made of it, and it is used as data too$/);
});

test('a jump that an input decides is no excuse', { skip }, async () => {
  // As if the lifter had built in where the calculated jump went. Behind the first opcode it is a fault.
  const more = 'case 4: p = p + x; break;';
  const source = vm({ before: 'let r = 1;', more, program: [0, 5, 4, 3, 3, 1, 9, 3, 0, 4, 2], call: '(1)' });
  const result = (0, eval)(source); // Our own code
  const { reading } = await wronglyRead(source, (code) => code.replace('{', `{ return ${result};`));
  assert.equal(reading.state, 'differs', JSON.stringify(reading));
});

test('the numbers and texts that a program compares with are tried', () => {
  const code =
    'if (r1 === 3) { v = r2 < 0x10; } if ("a b" == r3) return x + 5;\nreturn q <= 7 ? "no" : r4 !== "\\u000a";';
  assert.deepEqual(comparedIn(code), [3, 4, 2, 16, 17, 15, 'a b', 7, 8, 6, '\n']);
  assert.deepEqual(comparedIn('return stopped("never went another way at 8") + 5 >> 3;'), []);
  const [, ...changes] = changesFor({ inputs: [{ path: [0], value: 'ab' }], lists: [], compared: [1234] }, 240);
  assert.ok(changes.some(([{ value }]) => value === 1234));
});

// There is little beside them, so the eight inputs that have to agree did not exist.
for (const alone of ['true', 'false', 'null', 'undefined']) {
  test(`${alone} as the only input can be checked`, { skip }, async () => {
    const said = await tried(vm({ program: PROGRAM, call: `(${alone})` }));
    agrees(said);
    assert.equal(said.stayed, said.tried);
  });
}

test('an argument that is not there is tried beside many others', { skip }, async () => {
  const code = `function f(l, u) { let h = 7; for (let i = 0; i < 13; i++) { h = h * 3 + l[i]; } return h + ':' + u; }`;
  const source = compile(code, { seed: 3 }).source([[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], undefined]);
  const said = await tried(source);
  agrees(said);
  // A program that takes it for a constant is found out.
  const { params } = programOf(await vmOf((await traceOf(source))[0]));
  const { name } = params.find((p) => p.value === undefined);
  const constant = (code) => code.replace(new RegExp(`(\\+ )${name}\\b`), '$1"undefined"');
  const { reading } = await wronglyRead(source, constant);
  assert.match(reading.differs, /^with argument 2, entry 1 = 0 the script/, JSON.stringify(reading));
});

test('of very many missing inputs only some are tried, and the others stay as they were', () => {
  const inputs = Array.from({ length: 20 }, (_, n) => ({ path: [n], value: undefined }));
  const changed = changesFor({ inputs, lists: [] }, 240).map((changes) => changes.map(({ path }) => path[0]));
  assert.deepEqual(
    [...new Set(changed.flat())].sort((a, b) => a - b),
    [...Array(12).keys()],
  );
  assert.ok(changed.every((paths) => paths.length <= 1));
});

// Each takes the input in an arrow function without braces. `loop` picks the handlers of r = (r * 3 + 5 ^ 9) * 3 + 4.
const LOOPS = {
  switch: `while (!out) switch (c[p++]) { case 0: r = r * 3 + c[p++] | 0; break; case 1: r = r ^ c[p++]; break;
    case 2: out = [r]; break; case 3: r = r + 7 | 0; }`,
  functions: `const h = [() => { r = r * 3 + c[p++] | 0; }, () => { r = r ^ c[p++]; }, () => { out = [r]; },
    () => { r = r + 7 | 0; }]; while (!out) h[c[p++]]();`,
  questions: `while (!out) { const op = c[p++]; if (op === 0) { r = r * 3 + c[p++] | 0; }
    else if (op === 1) { r = r ^ c[p++]; } else if (op === 2) { out = [r]; } else { r = r + 7 | 0; } }`,
};
const ARROWS = {
  'and gives what another one gives': 'const f = (x) => run(x); f(5)',
  'without a bracket around its argument': 'const f = x => run(x); f(5)',
  'that gives an object': 'const f = (x) => ({ v: run(x) }); f(5).v',
  'that gives another one': 'const f = (x) => (y) => run(x + y); f(5)(6)',
  'in brackets, with a comment and another arrow': 'const f = (x) /* => */ => ((run(((n) => n)(x)))); f(5)',
  'in a list of the page': '[5].map((x) => run(x))[0]',
  'beside `arguments` of the function around it':
    '(function () { const f = (x) => run(x + arguments[0]); return f(5); })(6)',
};
for (const [how, call] of Object.entries(ARROWS))
  for (const [kind, loop] of Object.entries(LOOPS)) {
    const source = `const c = ${JSON.stringify(PROGRAM)};
      function run(x) { let p = 0, r = x, out; ${loop} return out[0]; } ${call}`;
    test(`an arrow function without braces takes other inputs, ${how}: ${kind}`, { skip }, async () => {
      const said = await tried(source);
      agrees(said);
      assert.ok(said.trial.tried > 20, JSON.stringify(said));
      // Another program is found, or the trial would say nothing.
      assert.equal((await wronglyRead(source, NO_SIGN)).reading.state, 'differs');
    });
  }

// The function that picks the handlers has no braces and no loop
const GOES_ON = {
  'by its handlers': `const go = () => h[c[p++]](), h = [() => { r = r * 3 + c[p++] | 0; return go(); },
    () => { r = r ^ c[p++]; return go(); }, () => r, () => { r = r + 7 | 0; return go(); }];`,
  'by itself': `const h = [() => { r = r * 3 + c[p++] | 0; }, () => { r = r ^ c[p++]; }, () => { out = r; },
    () => { r = r + 7 | 0; }], go = () => (h[c[p++]](), out === undefined ? go() : out);`,
};
for (const [how, go] of Object.entries(GOES_ON))
  test(`an interpreter that is an arrow function without braces is tried, called ${how}`, { skip }, async () => {
    const said = await tried(`const c = ${JSON.stringify(PROGRAM)}; let p, r, out; ${go}
      const run = (x) => { p = 0; r = x; out = undefined; return go(); }; run(5)`);
    agrees(said);
    assert.ok(said.trial.tried > 20);
  });

// The list belongs to the function around the arrow function, whichever of them the other input goes into
for (const [who, given, result] of [
  ['the function around it', '6', 'r ^ arguments[0]'],
  ['the arrow function', '', 'r ^ arguments.length'],
  ['the arrow function, and the list is empty', '', 'r ^ (arguments[0] === undefined ? 1 : 2)'],
])
  test(`\`arguments\` in an arrow function, and the input is that of ${who}`, { skip }, async () => {
    const loop = LOOPS.switch.replace('out = [r]', `out = [${result}]`);
    const said = await tried(`const c = ${JSON.stringify(PROGRAM)}; (function () {
      const f = (x) => { let p = 0, r = x, out; ${loop} return out[0]; }; return f(5); })(${given})`);
    neverDiffers(said);
    assert.ok(said.trial.tried > 20, JSON.stringify(said));
  });

// The program comes in as an argument, and its numbers find the handlers in objects with other things.
const BOXES = {
  'in an object': [
    '{ 0: { used: 0, f: A }, 1: { used: 0, f: B }, 2: { used: 0, f: D }, 3: { used: 0, f: E } }',
    'box.f',
  ],
  'in a list': ['[{ used: 0, f: A }, { used: 0, f: B }, { used: 0, f: D }, { used: 0, f: E }]', 'box.f'],
};
for (const [where, [boxes, inside]] of Object.entries(BOXES))
  test(`a handler that the program finds ${where} is picked by no input`, { skip }, async () => {
    const said = await tried(`function machine(c, r) { let p = 0, out;
      const A = () => { r[0] = r[0] * 3 + c[p++] | 0; }, B = () => { r[0] ^= c[p++]; };
      const D = () => { out = [r[0]]; }, E = () => { r[0] = r[0] + 7 | 0; };
      const boxes = ${boxes}, take = (n) => { const box = boxes[n]; box.used++; return ${inside}; };
      while (!out) take(c[p++])(); return out[0]; }
      machine(${JSON.stringify(PROGRAM)}, [5])`);
    agrees(said);
    assert.ok(said.trial.tried > 20, JSON.stringify(said));
  });

test('a box that the program finds with a key of the caller is picked by no input', { skip }, async () => {
  const said = await tried(`function machine(c, r, key) { let p = 0, out;
    const boxes = [{ used: 0, f: () => { r[0] = r[0] * 3 + c[p++] | 0; } }, { used: 0, f: () => { r[0] ^= c[p++]; } },
      { used: 0, f: () => { out = [r[0]]; } }, { used: 0, f: () => { r[0] = r[0] + 7 | 0; } }];
    while (!out) { const box = boxes[c[p++] ^ key]; box.used++; box.f(); } return out[0]; }
    machine([1, 5, 2, 0, 9, 2, 1, 4, 3], [5], 1)`);
  neverDiffers(said);
  assert.ok(said.trial.tried > 20, JSON.stringify(said));
});

// The names of the machine's own fields are decoded, and something that came in is asked on the way. That looks like a
// list that an input picked, but with other inputs it is the same one.
const NAMES = {
  'by ?:': "const name = (n) => (given.calls < 9 ? ['code', 'regs'][n] : 'none');",
  'by a way out': "const name = (n) => { if (given.calls > 9) return 'none'; return ['code', 'regs'][n]; };",
};
for (const [how, name] of Object.entries(NAMES))
  for (const [kind, loop] of Object.entries(LOOPS))
    test(`registers whose name is decoded ${how} are picked by no input: ${kind}`, { skip }, async () => {
      const said = await tried(`function start(x, given) { ${name}
        const m = { code: ${JSON.stringify(PROGRAM)}, regs: [x, 7] };
        const c = m[name(0)], g = m[name(1)]; let p = 0, out;
        ${loop.replaceAll(/\br\b/g, 'g[0]').replaceAll('out = [g[0]]', 'out = [g[0] ^ g[1]]')} return out[0]; }
        start(5, { calls: 0 })`);
      agrees(said);
      assert.ok(said.trial.tried > 20, JSON.stringify(said));
    });
