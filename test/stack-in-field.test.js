// A VM can be a class that keeps its stack, its registers and its position in fields. The stack is worked out all the
// same, and no line of the program says push or pop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// do { x = Math.imul(x, 29) ^ n } while (--n)
const PROGRAM = [0, 0, 1, 29, 2, 0, 1, 3, 5, 0, 0, 1, 1, 1, 4, 5, 1, 0, 1, 7, 0, 0, 0, 6];
const two = (calculate) => `{ const b = POP, a = POP; STACK.push(${calculate}); break; }`;
const LOOP = `while (true) switch (NEXT) {
  case 0: STACK.push(SLOTS[NEXT]); break;
  case 1: STACK.push(NEXT); break;
  case 2: ${two('Math.imul(a, b)')}
  case 3: ${two('a ^ b')}
  case 4: ${two('a - b')}
  case 5: SLOTS[NEXT] = POP; break;
  case 6: return POP;
  case 7: { const to = NEXT; if (POP) AT = to; break; }
}`;
const withNames = (names) => LOOP.replace(/\b[A-Z]{2,}\b/g, (name) => names[name]);
const fields = (sign) => ({
  STACK: `this.${sign}stack`,
  SLOTS: `this.${sign}slots`,
  AT: `this.${sign}at`,
  NEXT: `c[this.${sign}at++]`,
  POP: `this.${sign}stack.pop()`,
});
const inClass = (sign, names = fields(sign), methods = '') => `(new (class {
  ${sign}at = 0; ${sign}stack = []; ${sign}slots = [0, 5]; ${sign}code;
  ${methods}
  run(c, x) { this.${sign}code = c; this.${sign}slots[0] = x; ${withNames(names)} }
})()).run([${PROGRAM}], 6)`;
const METHODS = '#pop() { return this.#stack.pop(); } #next() { return this.#code[this.#at++]; }';
const WAYS = {
  'private fields': inClass('#'),
  'public fields': inClass(''),
  'private fields and methods': inClass('#', { ...fields('#'), NEXT: 'this.#next()', POP: 'this.#pop()' }, METHODS),
};
for (const [name, script] of Object.entries(WAYS))
  test(`the stack is worked out in ${name}`, { skip }, async () => {
    const choice = await chooseVm((await traceOf(script))[0], resultOf);
    const { state, why } = readingOf(choice);
    assert.equal(state, 'checked', why.join('; '));
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.match(code, /r0 = Math\.imul\(r0, 29\) \^ r1;/, code);
    assert.doesNotMatch(code, /push|pop|length/, code);
  });
