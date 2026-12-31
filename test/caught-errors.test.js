// #503: an error that the engine throws and somebody catches. The operation that fails gives it, for one input and not
// for another. `throw x` in a script was explained, and `null[x]` or a call of what is no function was not.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

// The instruction runs for y = 6 and for y = 11: one of them throws and the other does not.
const caught = (does, after = 'e.name + y') => `try { r[t] = ${does}; } catch (e) { r[t] = ${after}; }`;
const FORMS = {
  'a field of nothing': `const o = [x, null][y & 1]; ${caught('o[0]')}`,
  'a field of nothing, and its message': `const o = [x, undefined][y & 1]; ${caught('o[0]', 'e.message')}`,
  'a call of what is no function': `const f = [Math.sqrt, 5][y & 1]; ${caught('f(y)')}`,
  'a call of a field that is not there': `const o = [x, y][y & 1]; ${caught('o.join()')}`,
  'a constructor that is none': `const F = [Set, 5][y & 1]; ${caught('new F([y]).size')}`,
  'a length that no list has': caught('new Array(y - 8).length'),
  'a text that is no JSON': `const o = ['[1, 2]', '[1,']; ${caught('JSON.parse(o[y & 1])[1]')}`,
  'in, for what is no object': `const o = [x, y][y & 1]; ${caught('0 in o')}`,
  'instanceof, for what is no function': `const F = [Array, y][y & 1]; ${caught('x instanceof F')}`,
  'in a function of the interpreter': `const at = (o) => o[0], o = [x, null][y & 1]; ${caught('at(o)')}`,
  'behind something that was written': `const o = [x, null][y & 1]; x.push(y); ${caught('o.length')} r[t] += x.join();`,
  'behind a call': `const o = [x, null][y & 1]; const n = x.push(7); ${caught('o[0] + n', 'e.name + n')}`,
  'the first of two': `const o = [null, x][y & 1]; ${caught('o[0] + JSON.parse(y)')}`,
  'the second of two': `const o = [x, null][y & 1]; ${caught('JSON.parse(y) + o[0]')}`,
  'with something that is done in any case': `const o = [x, null][y & 1]; let n = 0; try { n = o[0]; } catch { n = -1; } finally { n += y; } r[t] = n;`,
  'whether there was one': `const o = [x, null][y & 1]; let is = false; try { o[0]; } catch (e) { is = e instanceof TypeError; } r[t] = is;`,
  'nothing that is taken apart': `const o = [x, null][y & 1]; try { const [a] = o; r[t] = a; } catch (e) { r[t] = e.name; }`,
  'nothing that is spread': `const o = [x, null][y & 1]; ${caught('[...o, y].join()')}`,
  'thrown on, and caught further out': `const o = [x, null][y & 1]; try { try { r[t] = o[0]; } catch (e) { x.push(9); throw e; } } catch (f) { r[t] = f.name + x.length; }`,
  'kept in a list': `const o = [x, null][y & 1]; try { x.push(o[0]); } catch (e) { x.push(e); } r[t] = String(x.at(-1)?.message ?? x.at(-1));`,
  'in a loop': `let n = 0; for (const v of [x, null, y]) { try { n += v.length > 2 ? 10 : 1; } catch { n += 100; } } r[t] = n;`,
};
// Those that throw for every input: only the value and the way behind it can be shown.
const ALWAYS = {
  'a name that nobody has': caught('nobodyHasThis'),
  'a field of null': caught('null[y]'),
  'a field of undefined': caught('undefined.x', 'e.name + e.message.length + y'),
  'a number that is called': caught('y()'),
  'a number that constructs': caught('new y()'),
};
const INPUTS = [
  [[5, 12, 7, 30], 6, 11],
  [[8], 2, 3],
  [[4, 9], 13, 20],
  [[], 7, 1],
  [[3, 9, 27], 4, 8],
];
for (const [kind, scriptOf] of Object.entries(KINDS))
  for (const [name, does] of Object.entries({ ...FORMS, ...ALWAYS }))
    test(`${kind}, ${name}`, { skip }, async () => {
      const source = scriptOf(does, '');
      const answers = await read(source, INPUTS[0]);
      assert.equal(answers.state, 'checked', `${answers.why}\n${answers.made?.code}`);
      for (const inputs of INPUTS)
        assert.equal(runs(answers, inputs, INPUTS[0]), answer(source, inputs), `${inputs}\n${answers.made.code}`);
    });

// Interpreters with a handler of their own around all instructions, for the `try` of their programs: 1 begins a block
// and says where its handler is, 2 ends one, 3 pushes the next input, 4 a constant, 5 reads a field, 6 adds, 7 reads
// JSON, 8 returns, 9 goes somewhere, 10 goes there as long as there are inputs.
const DOES = {
  1: 'h.push(C[p++]);',
  2: 'h.pop();',
  3: 's.push(a[n++]);',
  4: 's.push(K[C[p++]]);',
  5: 'const k = s.pop(); s.push(s.pop()[k]);',
  6: 'const k = s.pop(); s.push(s.pop() + k);',
  7: 's.push(JSON.parse(s.pop()));',
  9: 'p = C[p];',
  10: 'p = n < a.length ? C[p] : p + 1;',
};
const CAUGHT = 'catch (e) { if (!h.length) throw e; p = h.pop(); s.push(e); }';
const does = Object.entries(DOES);
const LOOPS = {
  'a switch in a loop in a try': `for (;;) { try { for (;;) switch (C[p++]) {
    ${does.map(([n, does]) => `case ${n}: { ${does} break; }`).join('\n    ')}
    case 8: return s.pop();
  } } ${CAUGHT} }`,
  'a try for each instruction': `for (;;) { const o = C[p++]; try {
    ${does.map(([n, does]) => `if (o === ${n}) { ${does} }`).join('\n    else ')}
    else return s.pop();
  } ${CAUGHT} }`,
  'a list of handlers': `const H = { ${does.map(([n, does]) => `${n}() { ${does} }`).join(', ')} };
  while (C[p] !== 8) { try { H[C[p++]](); } ${CAUGHT} }
  return s.pop();`,
};
const vmOf = (loop, code) => `(function (x, y, z) {
  const a = [x, y, z], C = [${code}], K = ['length', 1, 'name', ''], s = [], h = []; let p = 0, n = 0;
  ${loop}
})`;
// let t = ''; for (const one of [x, y, z]) { try { t += one.length; } catch (e) { t += e.name; } } return t;
const PROGRAMS = {
  'a field': [[4, 3, 1, 11, 3, 4, 0, 5, 2, 9, 14, 4, 2, 5, 6, 10, 2, 8], [['abc', null, 'no'], [undefined, '', null], ['x', 'yy', 'z'], [null, null, [1, 2]]]], // prettier-ignore
  JSON: [[4, 3, 1, 9, 3, 7, 2, 9, 12, 4, 2, 5, 6, 10, 2, 8], [['7', '{', '12'], ['[', '1', '2'], ['5', '6', '7'], ['x', 'y', '"z"']]], // prettier-ignore
};
const show = (input) => input.map((v) => (v === undefined ? 'undefined' : JSON.stringify(v))).join(', ');
// A program that comes to a way which nobody recorded stops with an error of its own. A `catch` in it took that one for
// an error of the program, and the answer was wrong and called right.
for (const [kind, scriptOf] of Object.entries(KINDS))
  test(`${kind}, a stop of the program goes through its own catch`, { skip }, async () => {
    const both = "const o = [x, null][y & 1], q = ['{', '[1]', '7', '{'][y & 3];";
    const source = scriptOf(`${both} ${caught('JSON.parse(q) + o[0]', 'e.name')}`, '');
    const vm = await read(source, INPUTS[0]);
    for (const inputs of INPUTS)
      try {
        assert.equal(runs(vm, inputs, INPUTS[0]), answer(source, inputs), vm.made.code);
      } catch (e) {
        if (!e.isStop) throw e;
      }
    assert.throws(() => INPUTS.forEach((inputs) => runs(vm, inputs, INPUTS[0])), { isStop: true });
  });

for (const [how, loop] of Object.entries(LOOPS))
  for (const [what, [program, inputs]] of Object.entries(PROGRAMS))
    test(`${what}, in a handler of the program: ${how}`, { skip }, async () => {
      const source = vmOf(loop, program);
      const [records] = await traceOf(`${source}(${show(inputs[0])})`);
      const choice = await chooseVm(records, resultOf);
      const { chosen } = choice;
      const { code, params } = chosen ? decompile(chosen.lifted, chosen.explained) : {};
      assert.equal(readingOf(choice).state, 'checked', `${readingOf(choice).why}\n${code}`);
      const [answers, own] = [vm.runInNewContext(`(${code})`), vm.runInNewContext(source)];
      for (const input of inputs) {
        const lists = { mem: input, code: program }; // What the program takes from outside
        assert.equal(
          answers(...params.map(({ name, value }) => lists[name] ?? value)),
          own(...input),
          `${show(input)}\n${code}`,
        );
      }
      assert.match(code, /catch \(/);
    });
