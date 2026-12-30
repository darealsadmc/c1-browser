// What one instruction does to a list more than once: two entries pushed, or some taken off and one put on by its
// number. And lists that a handler makes for itself: they leave the code only if nothing looks at them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 0: a number, 1: the input, 2: add, 3: multiply, 4: the case, 5: end, 6: xor
const script = (body, code, before = '') => `(function (a) {
  const c = [${code}], s = []; let p = 0, kept = null; ${before}
  for (;;) switch (c[p++]) {
    case 0: s.push(c[p++]); break;
    case 1: s.push(a); break;
    case 2: s.push(s.pop() + s.pop() | 0); break;
    case 3: s.push(Math.imul(s.pop(), s.pop())); break;
    case 4: { ${body} break; }
    case 5: return s.pop();
    case 6: s.push(s.pop() ^ s.pop()); break;
  }
})`;
const TWO = [1, 0, 7, 3, 4, 11, 6, 2, 0, 5, 3, 4, 13, 6, 3, 0, 9, 2, 5];
const FORMS = {
  'two entries behind the end': [`s[s.length] = c[p]; s[s.length] = c[p++] + 1;`, TWO],
  'three entries, of which one is taken off again': [
    `s[s.length] = c[p]; s[s.length] = c[p++] + 1; s[s.length] = 5; s.pop();`,
    TWO,
  ],
  'one taken off and two put on by their number': [
    `const x = s.pop(); s[s.length] = x ^ c[p]; s[s.length] = x + c[p++] | 0;`,
    [1, 0, 7, 3, 4, 11, 6, 0, 5, 3, 4, 13, 2, 0, 9, 2, 5],
  ],
  'a length that is set and then outgrown': [
    `const x = s[s.length - 1]; s.length = s.length - 1; s[s.length] = x + 1 | 0; s[s.length] = c[p++];`,
    [1, 0, 7, 3, 4, 11, 6, 0, 5, 3, 4, 13, 2, 0, 9, 2, 5],
  ],
  'an entry behind a gap': [`s[s.length + 1] = c[p++]; s[s.length - 2] = 3;`, TWO],
  // The list that the handler makes is seen from outside: by the next instruction, by its length, or by a function.
  'a list that the next instruction reads': [
    `if (kept) { s.push(kept[0] + kept.length); kept = null; } else { kept = [a & 255, 2]; kept[2] = 9; } p++;`,
    [1, 0, 7, 3, 4, 0, 4, 0, 6, 0, 5, 3, 4, 0, 4, 0, 2, 5],
  ],
  'a list under two names': [`const l = [], m = l; l[0] = s[s.length - 1]; l[1] = c[p++]; s.push(m[0] ^ m[1]);`, TWO],
  'a list that a function adds up': [
    `const l = []; l[0] = s[s.length - 1]; l[1] = c[p++]; s.push(sum(l) | 0);`,
    TWO,
    'const sum = (l) => { let n = 0; for (let i = 0; i < l.length; i++) n += l[i]; return n; };',
  ],
};
const OTHERS = [0, 1, 2, 9, 77, 1000, -5, 123456789];

function answers({ code, params }, x) {
  const stop = (why) => {
    throw new Error(`stops: ${why}`);
  };
  const program = vm.runInThisContext(`(function (stopped, unexplained) { return ${code}; })`)(stop, stop);
  return program(...params.map(({ value }) => (value === 41 ? x : value?.what === 'Array' ? [] : value)));
}

for (const [name, [body, code, before]] of Object.entries(FORMS))
  test(name, { skip }, async () => {
    const source = script(body, code, before);
    const choice = await chooseVm((await traceOf(`${source}(41)`))[0], resultOf);
    const reading = readingOf(choice);
    assert.ok(choice.chosen, JSON.stringify(reading));
    const made = decompile(choice.chosen.lifted, choice.chosen.explained);
    for (const x of OTHERS) assert.equal(answers(made, x), vm.runInThisContext(source)(x), made.code);
    assert.match(reading.state, /^(checked|fits|assumed)$/, JSON.stringify(reading));
  });
