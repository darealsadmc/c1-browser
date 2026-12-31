// A handler makes an object whose constructor has a loop. The loop is a stretch of its own, so the object that the
// handler gets is from an earlier one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const KINDS = {
  'a list of functions': (all) =>
    `const H = [${all.map((b) => `() => { ${b} }`)}]; function run(a) { ip = 0; s = []; out = null; while (!out) H[C[ip++]](a); return out[0]; }`,
  'a switch': (all) =>
    `function run(a) { ip = 0; s = []; out = null; while (!out) switch (C[ip++]) { ${all.map((b, n) => `case ${n}: { ${b} break; }`).join(' ')} } return out[0]; }`,
  questions: (all) =>
    `function run(a) { ip = 0; s = []; out = null; while (!out) { const op = C[ip++]; ${all.map((b, n) => `if (op === ${n}) { ${b} }`).join(' else ')} } return out[0]; }`,
};
const FILL = 'this.n = n; this.s = []; for (var i = 0; i < 3; i++) this.s[i] = n + i;';
const FRAME = `function Frame(n) { ${FILL} }`;
// What stands before the interpreter, how the handler makes the object of `n`, and what the program makes it of
const FORMS = {
  'by a function': [FRAME, 's.push(new Frame(n));'],
  'by a class': [`class Frame { constructor(n) { ${FILL} } }`, 's.push(new Frame(n));'],
  'by a function that a function calls': [`${FRAME} const make = (n) => new Frame(n);`, 's.push(make(n));'],
  'by a class that extends another': [
    `class Base { constructor(n) { ${FILL} } } class Frame extends Base { constructor(n) { super(n); this.n += 1; } }`,
    's.push(new Frame(n));',
  ],
  'and changed at once': [FRAME, 'const f = new Frame(n); f.n++; f.s[2] *= 2; s.push(f);'],
  'and asked for something at once': [FRAME, 's.push(new Frame(n)); if (s[s.length - 1].n > 5) s[s.length - 1].n = 1;'],
  'that has a method which is called': [
    `${FRAME} Frame.prototype.more = function () { this.n += this.s[1]; return this; };`,
    's.push(new Frame(n).more());',
  ],
  'by two loops': [`function Frame(n) { ${FILL} for (var k in this.s) this.s[k] *= 2; }`, 's.push(new Frame(n));'],
  'twice in one handler': [FRAME, 'const f = new Frame(n), g = new Frame(n + 2); f.n = g.s[1]; g.n = 7; s.push(f);'],
  'one out of the other': [
    `function Frame(n, up) { this.up = up; ${FILL} }`,
    'const f = new Frame(n, new Frame(n + 3)); f.n += f.up.s[2]; s.push(f);',
  ],
  'by one that returns something else': [
    `const last = { n: 1, s: [1, 2, 3] }; function Frame(n) { ${FILL} last.n = this.s[1]; return last; }`,
    's.push(new Frame(n)); last.s[2]++;',
  ],
  'of the input': [FRAME, 's.push(new Frame(n + a));'],
};
// These two are not read in a handler without a constructor either, so nothing may say that they are.
const NOT_READ = {
  'by a constructor that calls itself': [
    'function Frame(n, deep) { this.n = n; this.s = []; for (var i = 0; i < 3; i++) this.s[i] = n + i; this.up = deep ? new Frame(n * 2, deep - 1) : null; this.n += deep; }', // prettier-ignore
    'const f = new Frame(n, 2); f.n += f.up.n + f.up.up.s[1]; s.push(f);',
  ],
  'with a loop as long as the input': [
    'function Frame(n) { this.n = n; this.s = [0, 0, 0]; for (var i = 0; i < n; i++) this.s[2] += i; }',
    's.push(new Frame(n + a));',
  ],
};
// (a + 0) * f(5).s[2] + f(5).n, plus (a + 1) * f(6).s[2] + f(6).n, xor'ed with the same of a + 3 and f(7)
const CODE = [0, 0, 1, 5, 2, 0, 1, 1, 6, 2, 3, 0, 3, 1, 7, 2, 4, 5];
const handlers = (make) => [
  's.push(a + C[ip++]);',
  `const n = C[ip++]; ${make}`,
  'const f = s.pop(); s.push(s.pop() * f.s[2] + f.n);',
  'const x = s.pop(); s.push(s.pop() + x);',
  'const x = s.pop(); s.push(s.pop() ^ x);',
  'out = [s.pop()];',
];
for (const [what, [before, make]] of Object.entries({ ...FORMS, ...NOT_READ }))
  for (const [kind, pick] of Object.entries(KINDS))
    test(`an object made ${what}: ${kind}`, { skip }, async () => {
      const list = kind === 'a list of functions'; // Its handlers do not see the argument
      const all = handlers(make).map((b) => (list ? b.replace(/\ba\b/g, 'given') : b));
      const text = pick(all).replace('run(a) {', list ? 'run(a) { given = a;' : 'run(a) {');
      const source = `const C = [${CODE}]; let ip, s, out, given; ${before} ${text}`;
      const [records] = await traceOf(`${source} run(4)`);
      const choice = await chooseVm(records, resultOf);
      const reading = readingOf(choice);
      const code = choice.chosen && decompile(choice.chosen.lifted, choice.chosen.explained).code;
      if (what in NOT_READ) return assert.match(reading.state, /^(fits|open|none)$/, `${reading.why}\n${code}`);
      assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
      const { stayed, tried } = choice.chosen.trial;
      assert.equal(stayed, tried);
    });
