// Interpreters whose registers begin as the arguments of their own function. The code of such a function has to be
// right for every number of arguments, also for those that no recorded call had: the function of the program and the
// one of the script get nothing to five of them, one beside the other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { OpenTrace } from '../src/open-vm.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';

const options = { skip: noHook || noCore, timeout: 300_000 };
const CALLS = "f(x) + ',' + f(x, y, 3) + ',' + f()";
const EACH = (f) => `[0, 1, 2, 3, 4, 5].map((n) => ${f}(...[7, 8, 9, 10, 11, 12].slice(0, n))).join()`;

/** `head`: the parameters, `regs`: what the registers begin as, `program`: what it does with them, `calls`: of it */
const machine = ({ head = '', regs, more = '', calls = CALLS, mode = '' }, program) => `(function (x, y) { ${mode}
  const c = [1, 4, 2, 0, ${program}];
  const call = (at) => function (${head}) { const regs = ${regs}; let p = at, acc = 0, f; while (true) switch (c[p++]) {
    case 1: f = call(c[p++]); break;
    case 2: return ${calls};
    case 3: acc = regs.length * 100; break;
    case 4: acc = acc + (regs[0] | 0); break;
    case 5: acc = acc ^ (regs[1] | 0); break;
    case 6: return acc;
    case 7: regs[0] = (regs[0] | 0) + 5; break;
    ${more} } };
  return call(0)(x, y); })(5, 9)`;
const KINDS = {
  'the rest of the arguments': { head: '...all', regs: 'all' },
  'the rest behind another one': { head: 'first, ...all', regs: 'all' },
  'the object `arguments`': { regs: 'arguments' },
  'a spread copy': { regs: '[...arguments]' },
  'a spread copy beside parameters': { head: 'a, b', regs: '[...arguments]' },
  'a copy by from()': { regs: 'Array.from(arguments)' },
  'a copy by slice()': { regs: '[].slice.call(arguments)' },
  'an object with entries': { head: '...all', regs: '{ 0: all[0], 1: all[1], length: all.length }' },
  'a list of two parameters': { head: 'a, b', regs: '[a, b]' },
  'a list with their number': { regs: '[arguments.length, arguments[0]]' },
  'a list with the number of the rest': { head: 'first, ...all', regs: '[all.length, all[0]]' },
};
const PROGRAMS = {
  'asks how many there are': [3, 4, 5, 6],
  'asks for two of them': [4, 4, 5, 6],
  'changes one and asks for it': [7, 4, 5, 6],
  'changes one and asks how many': [7, 3, 4, 5, 6],
};
/** What the program says of the calls, as a whole, and of the same function with other numbers of arguments */
async function read(kind, program) {
  const [records] = await traceOf(machine(kind, program));
  const vm = await new OpenTrace(records).choose({ runScript: resultOf });
  const { source } = vm.script(1);
  const call = /return (\w+)\(.*;/g;
  const [, f] = [...source.matchAll(call)].at(-1); // The first function stands around the others.
  return { source, ...vm.about, other: source.replace(call, (all, one) => (one === f ? `return ${EACH(f)};` : all)) };
}
const isOpen = ({ source, reading }) => reading.state === 'open' && /stopped\(|unexplained\(/.test(source);
const isRight = (kind, program, { source, other }) => {
  for (const [ours, script] of [
    [source, machine(kind, program)],
    [other, machine({ ...kind, calls: EACH('f') }, program)],
  ])
    assert.equal(String(runInNewContext(ours)), String(runInNewContext(script)), ours);
};

for (const [name, kind] of Object.entries(KINDS))
  for (const [what, program] of Object.entries(PROGRAMS))
    test(`${name}, and it ${what}`, options, async () => {
      const found = await read(kind, program);
      const { reading, score, source } = found;
      assert.equal(score.stepsExplained, score.steps, source);
      assert.match(reading.state, /^(checked|assumed)$/, `${reading.why}\n${source}`);
      isRight(kind, program, found);
    });

// What the recorded calls leave open
const TWICE = "f(x, y) + ',' + f(y, x)";
const LESS = "f(x) + ',' + f()";
const SEVERAL = {
  'a list that is longer than each call': [{ head: 'a, b', regs: '[a, b]', calls: LESS }, [3, 4, 5, 6]],
  'two of three parameters': [
    { head: 'a, b, d', regs: '[b, d]', calls: "f(x, y, 3) + ',' + f(y, x, 4) + ',' + f(x, 4, y)" },
    [3, 4, 5, 6],
  ],
  'a list that is longer than each call, and it writes': [
    { head: 'a, b', regs: '[a, b]', calls: LESS, more: 'case 8: regs[1] = 3; break;' },
    [8, 3, 4, 5, 6],
  ],
  'an object with a length of its own': [
    { head: 'a, b', regs: '{ 0: a, 1: b, length: 2 }', calls: LESS, more: 'case 8: regs[1] = 3; break;' },
    [5, 8, 3, 4, 5, 6],
  ],
  'an object with the entries turned around': [
    { head: '...all', regs: '{ 0: all[1], 1: all[0], length: all.length }' },
    [7, 3, 4, 5, 6],
  ],
  'a list with an entry of its own': [{ head: 'a, b', regs: '[a, b, 4]' }, [3, 4, 5, 6]],
  'two parameters, one of them given as undefined': [
    { head: 'a, b', regs: '[a, b]', calls: "f(x, undefined) + ',' + f(y)" },
    [3, 4, 5, 6],
  ],
  'one of two parameters, and the other is given as undefined': [
    { head: 'a, b', regs: '[a]', calls: "f(x, undefined) + ',' + f(y)" },
    [3, 4, 6],
  ],
  'nothing in a list, beside the number of arguments': [
    { head: '...all', regs: '[void 0, all.length]', calls: 'f(undefined) + f() + x' },
    [3, 4, 5, 6],
  ],
  'an argument that is undefined each time': [{ head: 'a', regs: '[a]', calls: 'f(undefined) + f()' }, [3, 4, 6]],
};
for (const [name, [kind, program]] of Object.entries(SEVERAL))
  test(name, options, async () => {
    const found = await read(kind, program);
    assert.match(found.reading.state, /^(checked|assumed)$/, `${found.reading.why}\n${found.source}`);
    isRight(kind, program, found);
  });
// The write made each list longer before its length was read: it can have been `[all[0], all[1]]` as well.
test('a list that a write can have made longer is not certain', options, async () => {
  const more = 'case 8: regs[1] = 3; break;';
  const { reading, source } = await read({ head: '...all', regs: 'all', more, calls: LESS }, [8, 3, 4, 5, 6]);
  assert.equal(reading.state, 'assumed', source);
});
// Each call left `b` out, and the list is as long as the call and not as the parameters.
test('a list that is as long as what too few arguments were is made of them', options, async () => {
  const kind = { head: 'a, b', regs: '[...arguments]', calls: "f(x) + ',' + f(y)" };
  const found = await read(kind, [3, 4, 5, 6]);
  assert.match(found.source, /\[\.\.\.arguments\]/);
  isRight(kind, [3, 4, 5, 6], found);
});
test('a list that is longer than what was read of it stays open', options, async () => {
  const found = await read({ head: '...all', regs: 'all.concat(7)', calls: TWICE }, [3, 4, 5, 6]);
  assert.ok(isOpen(found), found.source);
});
test('the length of an object does not grow with its entries', options, async () => {
  const regs = '{ 0: all[0], 1: all[1], length: Math.max(all.length, 2) }';
  const kind = { head: '...all', regs, more: 'case 8: regs[1] = 3; break;', calls: LESS };
  const { reading, source } = await read(kind, [8, 3, 4, 5, 6]);
  assert.equal(reading.state, 'assumed', source);
  assert.match(source, /length": 2 \/\* assumed/, source);
});

// `[a, b]` and `[...arguments]` are the same for two arguments and for no other number.
const ONE_NUMBER = /f\d+ being called with 2 arguments, which mem is made of/;
// Where V8 made the list of what came, or the function copied that, nobody has to choose.
const MADE_OF_IT = [
  'the rest of the arguments',
  'the object `arguments`',
  'a spread copy',
  'a spread copy beside parameters',
  'a copy by from()',
  'a copy by slice()',
];
const ENTRY_BY_ENTRY = ['a list of two parameters', 'an object with entries'];
for (const name of [...MADE_OF_IT, ...ENTRY_BY_ENTRY])
  for (const [calls, isSaid] of [
    [TWICE, ENTRY_BY_ENTRY.includes(name)],
    [CALLS, false],
    ["f(x, y) + ',' + f(x)", false],
  ])
    test(`${name}, and it says whether one number of arguments was all there was: ${calls}`, options, async () => {
      const kind = { ...KINDS[name], calls };
      const found = await read(kind, [3, 4, 5, 6]);
      const { reading, source } = found;
      assert.equal(String(runInNewContext(source)), String(runInNewContext(machine(kind, [3, 4, 5, 6]))), source);
      assert.equal(ONE_NUMBER.test(reading.assumed?.join()), isSaid, `${reading.assumed}\n${source}`);
      if (calls === TWICE) assert.equal(reading.state, isSaid ? 'assumed' : 'checked', `${reading.why}\n${source}`);
      if (!isSaid) isRight(kind, [3, 4, 5, 6], found);
    });
const PARTS = {
  'two of three parameters': [{ head: 'a, b, d', regs: '[b, d]', calls: "f(x, y, 3) + ',' + f(y, x, 4)" }, 3],
  'one parameter': [{ head: 'a', regs: '[a]', calls: "f(x) + ',' + f(y)" }, 1],
};
for (const [name, [kind, count]] of Object.entries(PARTS))
  test(`a list of ${name} says with how many arguments it was recorded`, options, async () => {
    const { reading, source } = await read(kind, [3, 4, 6]);
    const said = `being called with ${count} argument${count > 1 ? 's' : ''}, which mem is made of`;
    assert.ok(reading.assumed?.join().includes(said), `${reading.assumed}\n${source}`);
  });
test('a list of its own says nothing of the number of arguments', options, async () => {
  const { reading, source } = await read({ head: 'a', regs: '[]', calls: TWICE }, [7, 4, 3, 6]);
  assert.doesNotMatch(String(reading.assumed), /being called with/, source);
});
// What the code of the interpreter says itself is no guess.
test('the first value of a variable of the interpreter is certain', options, async () => {
  const { reading, source } = await read(KINDS['the rest of the arguments'], [4, 4, 5, 6]);
  assert.equal(reading.state, 'checked', source);
});

// In sloppy code `arguments[0]` is another name for the first parameter, but only if a call brought one.
const MORE = 'case 8: a = (a | 0) + 1000; break; case 9: acc = acc + (a | 0) * 7; break;';
const ALIASES = {
  'none is written': [4, 9, 6],
  'a parameter that is written': [8, 4, 5, 6],
  'an entry that is written': [7, 9, 4, 6],
  'both are written': [8, 7, 9, 3, 4, 6],
};
const NOTHING = "f() + ',' + f()";
const SHARED = /as many parameters as the recorded ones/;
for (const [name, program] of Object.entries(ALIASES))
  for (const calls of [CALLS, TWICE, NOTHING])
    test(`${name}, where both are one: ${calls}`, options, async () => {
      const kind = { head: 'a, b', regs: 'arguments', more: MORE, calls };
      const found = await read(kind, program);
      const { reading, source } = found;
      if (isOpen(found)) return;
      assert.equal(String(runInNewContext(source)), runInNewContext(machine(kind, program)), source);
      if (program.some((op) => op === 7 || op === 8)) assert.match(reading.assumed.join(), SHARED, source);
      else if (calls === NOTHING) assert.notEqual(reading.state, 'checked', source);
      else isRight(kind, program, found);
    });

// A parameter that the call left out is no entry of `arguments`, and with `'use strict'` none is.
const LEFT_OUT = {
  'nothing is written': [4, 9, 6],
  'it asks how many': [3, 4, 9, 6],
  'an entry is read, written and read': [4, 7, 4, 9, 6],
  'an entry is written, and the parameter is read': [7, 9, 6],
  'a parameter is written, and the entry is read': [8, 4, 9, 6],
  'an entry is written, and it asks how many': [7, 3, 4, 9, 6],
};
const SAME = ["f() + ',' + f()", "f(x) + ',' + f(y)"]; // Say nothing about another number of arguments
const OTHER = ["f(x) + ',' + f()", "f(x, y) + ',' + f(x)", "f(x, undefined) + ',' + f(y)"];
for (const mode of ['', "'use strict';"])
  for (const [name, program] of Object.entries(LEFT_OUT))
    for (const calls of [...SAME, ...OTHER])
      test(`${mode || 'sloppy'} arguments of too few, ${name}: ${calls}`, options, async () => {
        const kind = { head: 'a, b', regs: 'arguments', more: MORE, calls, mode };
        const found = await read(kind, program);
        const { reading, source } = found;
        if (!mode && isOpen(found)) return;
        assert.equal(String(runInNewContext(source)), String(runInNewContext(machine(kind, program))), source);
        const isSaid = SAME.includes(calls) ? reading.state !== 'checked' : SHARED.test(reading.assumed?.join());
        if (!isSaid) isRight(kind, program, found);
      });

// Who starts the program says how many arguments there are. Nobody knows it where a Map calls, which gives three.
const STARTS = {
  'call()': 'f.call(null, x)',
  'apply()': 'f.apply(null, [x, y, 3])',
  'apply() without a list': 'f.apply(null)',
  'apply() with arguments': '(function () { return f.apply(null, arguments); })(x)',
  'apply() with arguments that end in undefined': '(function () { return f.apply(null, arguments); })(x, undefined)',
  'apply() with arguments that were cut': '(function () { arguments.length = 0; return f.apply(null, arguments); })(x)',
  'a spread': 'f(...[x])',
  'bind()': 'f.bind(null, x)(y, 3)',
  'map()': '[x].map(f)[0]',
  'reduce()': '[x, y].reduce(f)',
  'replace()': "'ab'.replace('b', f).slice(1)",
  'forEach() of a Map': '(new Map([[undefined, x]]).forEach(f), out)',
};
const startedBy = (start, mode) => `(function (x, y) { ${mode}
  const c = [3, 12, 7, 4, 10, 5, 9, 11, 4, 5, 9, 11, 6];
  let out;
  const f = function (a, b) { const regs = arguments; let p = 0, acc = 0; while (true) switch (c[p++]) {
    case 3: acc = regs.length * 100; break;
    case 4: acc = acc + (regs[0] | 0); break;
    case 5: acc = acc ^ (regs[1] | 0); break;
    case 6: return (out = acc);
    case 7: regs[0] = (regs[0] | 0) + 5; break;
    case 10: regs[1] = 20; break;
    case 11: acc = acc + (b | 0) * 3; break;
    case 12: acc = acc + (regs[2] === undefined ? 1 : 2); break;
    ${MORE} } };
  return ${start}; })(5, 9)`;
for (const mode of ['', "'use strict';"])
  for (const [name, start] of Object.entries(STARTS))
    test(`${mode || 'sloppy'} arguments of a function that ${name} calls`, options, async () => {
      const script = startedBy(start, mode);
      const [records] = await traceOf(script);
      const vm = await new OpenTrace(records).choose({ runScript: resultOf });
      const { source } = vm.script(1);
      const isSeen = name !== 'forEach() of a Map';
      if (!isSeen && isOpen({ source, ...vm.about })) return;
      assert.equal(String(runInNewContext(source)), String(runInNewContext(script)), source);
    });
