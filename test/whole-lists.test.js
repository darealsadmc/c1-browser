// What is read of a whole list, as with join(), slice() or JSON.stringify(), is what the list held at that moment. The
// code may not ask later, when something was pushed or written, also through another name of the same list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// r0 is the input, r1 and r2 hold lists, r3 a list or a second name of one, r4 and r5 what was read of them. The answer
// is r6, a text to which the parts are added.
const OPS = {
  move: 'r[c[p++]] = r[c[p++]]',
  list: 'r[c[p++]] = []',
  push: 'r[c[p++]].push(String.fromCharCode(c[p++] + 97))',
  pushInput: 'r[c[p++]].push(r[0])',
  pop: 'r[c[p++]] = r[c[p++]].pop()',
  write: 'r[c[p++]][c[p++]] = String.fromCharCode(c[p++] + 65)',
  entry: 'r[c[p++]] = r[c[p++]][c[p++]]',
  length: 'r[c[p++]] = r[c[p++]].length',
  reverse: 'r[c[p++]].reverse()',
  join: "r[c[p++]] = r[c[p++]].join('')",
  slice: 'r[c[p++]] = r[c[p++]].slice(1)',
  concat: 'r[c[p++]] = r[c[p++]].concat(r[c[p++]])',
  indexOf: 'r[c[p++]] = r[c[p++]].indexOf(String.fromCharCode(c[p++] + 97))',
  includes: 'r[c[p++]] = r[c[p++]].includes(String.fromCharCode(c[p++] + 97))',
  apply: "r[c[p++]] = ''.concat.apply('', r[c[p++]])",
  spread: "r[c[p++]] = ''.concat(...r[c[p++]])",
  stringify: 'r[c[p++]] = JSON.stringify(r[c[p++]])',
  keys: 'r[c[p++]] = Object.keys(r[c[p++]]).length',
  add: "r[6] += ';' + r[c[p++]]",
  end: 'return r[6]',
};
const NAMES = Object.keys(OPS);
const script = (program, x) => `(function (x) {
  const c = ${JSON.stringify(program.flatMap(([name, ...given]) => [NAMES.indexOf(name), ...given]))};
  const r = [x, 0, 0, 0, 0, 0, ''];
  let p = 0;
  while (true) switch (c[p++]) {
    ${NAMES.map((name, n) => `case ${n}: ${OPS[name]}; break;`).join('\n    ')}
  }
})(${JSON.stringify(x)})`;
const run = (source) => (0, eval)(source); // Our own code, see above
const INPUTS = ['in', '', 'b', 7, -1.5, null, true];

async function isRight(program) {
  const seen = 'in';
  const choice = await chooseVm((await traceOf(script(program, seen)))[0], resultOf);
  const { state, why } = readingOf(choice);
  assert.ok(choice.chosen, `${why.join('; ')}\n${JSON.stringify(program)}`);
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const vm = new Function('stopped', `return ${code}`)((why) => {
    throw new Error(`stopped: ${why}`);
  });
  for (const x of INPUTS) {
    const given = params.map(({ value }) => (value === seen ? x : value));
    // A way that nobody recorded stops the program, which is no wrong answer.
    let got;
    try {
      got = vm(...given);
    } catch (e) {
      assert.match(e.message, /^stopped/, code);
      assert.notEqual(x, seen, code);
      continue;
    }
    assert.equal(got, run(script(program, x)), `${JSON.stringify(x)}\n${code}`);
  }
  assert.doesNotMatch(state, /^(none|differs|wrong)$/, `${why.join('; ')}\n${code}`);
}

const FILLED = [['list', 1], ['push', 1, 0], ['pushInput', 1], ['push', 1, 1]]; // prettier-ignore
const LATER = [['add', 4], ['join', 5, 1], ['add', 5], ['end']]; // prettier-ignore
const READS = {
  join: ['join', 4, 1],
  slice: ['slice', 4, 1],
  concat: ['concat', 4, 1, 1],
  indexOf: ['indexOf', 4, 1, 2],
  includes: ['includes', 4, 1, 2],
  apply: ['apply', 4, 1],
  spread: ['spread', 4, 1],
  'JSON.stringify': ['stringify', 4, 1],
  'Object.keys': ['keys', 4, 1],
  length: ['length', 4, 1],
  'an entry': ['entry', 4, 1, 0],
};
const CHANGES = {
  'a push': [['push', 1, 2]],
  'a push through a second name': [['push', 3, 2]],
  'a write through a second name': [['write', 3, 0, 2]],
  'a built-in function through a second name': [['reverse', 3]],
  'a pop': [['pop', 5, 1]],
};
for (const [read, instruction] of Object.entries(READS))
  test(`what was read before a list changed stays as it was: ${read}`, { skip }, async () => {
    for (const change of Object.values(CHANGES))
      await isRight([...FILLED, ['move', 3, 1], instruction, ...change, ...LATER]);
  });

// #418
test('a pop of an empty list takes nothing away', { skip }, () =>
  isRight([...FILLED, ['list', 2], ['push', 2, 3], ['pop', 5, 2], ['pop', 5, 2], ['push', 2, 4], ['pop', 5, 1], ['add', 5], ['join', 4, 2], ['add', 4], ['end']])); // prettier-ignore

// Programs of chance, the same ones each time.
function randomProgram(seed) {
  let state = seed;
  const below = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % n;
  };
  const of = (list) => list[below(list.length)];
  const program = [['list', 1], ['push', 1, below(5)], ['pushInput', 1], ['list', 2], ['push', 2, below(5)]]; // prettier-ignore
  const lengths = [0, 2, 1];
  let third = of([1, 2]); // Which list the second name stands for
  program.push(['move', 3, third]);
  const longer = (at, by) => {
    lengths[at === 3 ? third : at] += by;
    return at;
  };
  const filled = () => of([1, 2, 3].filter((at) => lengths[at === 3 ? third : at] > 1));
  const list = () => of([1, 2, 3]);
  const waiting = new Set(); // Registers that hold what was read and was not added yet
  const reads = () => {
    const to = of([4, 5]);
    waiting.add(to);
    const [name] = [of(['join', 'slice', 'concat', 'indexOf', 'includes', 'stringify', 'keys', 'length', 'entry'])];
    const more = { concat: () => [list()], indexOf: () => [below(5)], includes: () => [below(5)], entry: () => [0] };
    return [name, to, list(), ...(more[name]?.() ?? [])];
  };
  const changes = [
    () => ['push', longer(list(), 1), below(5)],
    () => ['push', longer(list(), 1), below(5)],
    () => ['pushInput', longer(list(), 1)],
    () => ['write', list(), 0, below(5)],
    () => ['reverse', list()],
    () => (filled() ? ['pop', 5, longer(filled(), -1)] : ['push', longer(1, 1), 0]),
    () => ['move', 3, (third = of([1, 2]))],
  ];
  for (let n = 0; n < 14; n++) {
    if (waiting.size && below(4) === 0) {
      const from = of([...waiting]);
      waiting.delete(from);
      program.push(['add', from]);
    } else program.push(below(5) < 2 ? reads() : of(changes)());
  }
  for (const from of waiting) program.push(['add', from]);
  for (const n of [1, 2]) program.push(['join', 4, n], ['add', 4]);
  return [...program, ['end']];
}
for (let seed = 1; seed <= 24; seed++)
  test(`a program of chance that fills, changes and reads lists: ${seed}`, { skip }, () =>
    isRight(randomProgram(seed)),
  );

// A list from outside that every round makes longer.
const longer = (does) => (x) => `(function (h) {
  const c = [1, 7, 2, 3, 1, 5, 2, 1, 3, 2, 3, 1, 9, 2, 3, 1, 4, 2, 0], L = [h, 2];
  let p = 0, n = h, out = '';
  const H = [, () => { n = n + c[p++] | 0; L.push(n); }, () => { ${does} }, () => { n = n ^ 85; }];
  while (c[p]) H[c[p++]]();
  return out + n;
})(${x})`;
const READ = {
  'by a plus sign': 'out = out + L; L.push(n);',
  'by a plus sign, in front': "out = L + '|' + out; L.push(n);",
  'by a plus sign, with a number': 'out = 3 + L; L.push(n);',
  'and taken apart': 'const s = [...L]; L[0] = 0; out += s.join();',
  'and copied into an object': 'const o = { ...L }; L[0] = 0; out += JSON.stringify(o);',
  'but for its first entry': 'const { 0: a, ...q } = L; L.push(n); out += JSON.stringify(q) + a;',
  'and how long that is written into it': "const a = L.join(); L.push(a.length); out = a + L.join(';');",
};
for (const [name, does] of Object.entries(READ))
  test(`a list is read as a whole ${name}`, { skip }, async () => {
    const make = longer(does);
    const choice = await chooseVm((await traceOf(make(6)))[0], resultOf);
    // JSON is a name of the page, which is taken for granted.
    assert.match(
      readingOf(choice).state,
      does.includes('JSON') ? /^assumed$/ : /^checked$/,
      readingOf(choice).why.join('; '),
    );
    const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
    for (const x of [6, 0, -4, 1e6]) {
      const given = params.map(({ value }) => (value === 6 ? x : typeof value === 'object' ? [x, 2] : value));
      assert.equal(new Function(`return ${code}`)()(...given), run(make(x)), `${x}\n${code}`);
    }
  });
