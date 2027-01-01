// A script tells its interpreter where the program begins, with which key it is read, and how much room a call needs.
// With another number there it runs another program, so none of these is an input. What the program works with is one,
// also where it lies in the same object.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf, wronglyRead } from './analysis.js';
import { skip } from './hook.js';

const PROGRAM = [2, 2, 0, 5, 3, 1, 9, 3, 0, 4, 2]; // Begins behind two numbers that nothing runs
const HANDLERS = (next) => `case 0: r = r * 3 + ${next} | 0; break;
    case 1: r = r ^ ${next}; break;
    case 2: return r;
    case 3: r = r + 7 | 0; break;`;

// The program calls a function of its own twice. Behind the room of the first call lies the stack.
const FRAMES = `const c = [1, 7, 9, 7, 9, 0, 3, 3, 5, 1, 1, 3, 0, 1, 3, 5], m = [], calls = [];
  let p = job.start, top = job.room, a = x;
  while (true) switch (c[p++]) {
    case 0: m[top++] = c[p++]; break;
    case 1: m[top++] = a; break;
    case 3: { const y = m[--top]; m[top - 1] = m[top - 1] + y | 0; break; }
    case 5: if (!calls.length) return m[top - 1]; a = calls.pop(); p = calls.pop(); break;
    case 7: { const to = c[p++]; calls.push(p, a); a = m[--top]; p = to; break; }
  }`;

const FORMS = {
  'where it begins, in an object, for a position in a variable': [
    `let p = job.start, r = x; const c = ${JSON.stringify(PROGRAM)};
     while (true) switch (c[p++]) { ${HANDLERS('c[p++]')} }`,
    '{ start: 2 }',
  ],
  'where it begins, for a position in a list': [
    `const m = [0, 0, 0]; m[2] = job.code.start; let r = x; const c = ${JSON.stringify(PROGRAM)};
     while (true) switch (c[m[2]++]) { ${HANDLERS('c[m[2]++]')} }`,
    '{ code: { start: 2 } }',
  ],
  'where it begins, for a position in an object': [
    `const state = { at: job.start }; let r = x; const c = ${JSON.stringify(PROGRAM)};
     while (true) switch (c[state.at++]) { ${HANDLERS('c[state.at++]')} }`,
    '{ start: 2 }',
  ],
  'the key that it is read with': [
    `let p = 2, r = x; const c = ${JSON.stringify(PROGRAM.map((n) => n ^ 23))}, next = () => c[p++] ^ job.key;
     while (true) switch (next()) { ${HANDLERS('next()')} }`,
    '{ key: 23 }',
  ],
  'how much room its first call needs': [FRAMES, '{ start: 0, room: 2 }'],
};
const scriptOf = ([body, job], x) => `(function (job, x) { ${body} })(${job}, ${x})`;
const run = (source) => (0, eval)(source); // Our own code, see above

async function read(source) {
  const found = await vmOf((await traceOf(source))[0]);
  return { reading: found.reading, made: programOf(found) };
}

for (const [name, form] of Object.entries(FORMS))
  test(`it is no input: ${name}`, { skip }, async () => {
    const { reading, made } = await read(scriptOf(form, 5));
    assert.equal(reading.differs, undefined);
    assert.ok(reading.trial.same >= 8 && reading.trial.answers >= 8, JSON.stringify(reading));
    assert.match(reading.state, /^(checked|fits|assumed)$/);
    const vm = run(`(${made.code})`);
    for (const x of [0, 1, -7, 400, 2 ** 31, '12'])
      assert.equal(
        vm(
          ...made.params.map(({ value }) => (value === 5 ? x : value?.what === 'object' ? run(`(${form[1]})`) : value)),
        ),
        run(scriptOf(form, JSON.stringify(x))),
        made.code,
      );
  });

// The program that is tried has the recorded value of x in it, as if it had been taken for a constant.
async function worked(source) {
  const { made } = await read(source);
  const { name } = made.params.find(({ value }) => value === 5);
  return (await wronglyRead(source, (code) => code.replace(') {', `) { ${name} = 5;`))).reading;
}
for (const [name, form] of Object.entries(FORMS))
  test(`an input beside it that the program leaves out is found: ${name}`, { skip }, async () => {
    const reading = await worked(scriptOf(form, 5));
    assert.equal(reading.state, 'differs', JSON.stringify(reading));
    assert.match(reading.differs, /^with argument 2 = /);
  });

test('an input that lies in the same object is found', { skip }, async () => {
  const [body] = FORMS['where it begins, for a position in a list'];
  const reading = await worked(`(function (job) { const { x } = job; ${body} })({ code: { start: 2 }, x: 5 })`);
  assert.equal(reading.state, 'differs', JSON.stringify(reading));
  assert.match(reading.differs, /^with argument 1, x = /);
});

test('an input that decides where the program begins is one', { skip }, async () => {
  const program = JSON.stringify([3, 3, 0, 5, 3, 1, 9, 3, 0, 4, 2]);
  const source = `(function (kind) { const m = [0, 0, 0]; m[2] = kind > 3 ? 2 : 0; let r = 1; const c = ${program};
     while (true) switch (c[m[2]++]) { ${HANDLERS('c[m[2]++]')} } })(5)`;
  const { reading } = await read(source);
  assert.equal(reading.state, 'differs', JSON.stringify(reading));
  assert.match(reading.differs, /^with argument 1 = /);
});
