// A handler brings a table of the interpreter into another order, with a function of its own or without one. The
// program is found in any case, and most handlers are read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { programIn } from './open-program.js';

const skip = noHook || noCore;
// K is the table, r the registers. The handler is given the register for its result and a number.
const HANDLERS = {
  'the smallest first': 'K.sort((a, b) => a - b); r[t] = K[a] + K[1];',
  'the largest first': 'K.sort((a, b) => b - a); r[t] = K[a] + K[1];',
  'by a number of the instruction': 'K.sort((u, v) => (u ^ a) - (v ^ a)); r[t] = K[1] + K[2];',
  'by an input': 'K.sort((u, v) => (u ^ r[a]) - (v ^ r[a])); r[t] = K[1] * 10 + K[2];',
  'with a function of the script': 'K.sort(less); r[t] = K[a] + K[1];',
  'without a function': 'K.sort(); r[t] = K[a] + K[1];',
  'an input in it': 'K[0] = r[a]; K.sort((a, b) => a - b); r[t] = K[1] * 10 + K[2];',
  'what sort() gives': 'r[t] = K.sort((a, b) => a - b)[a] + K[1];',
  'a copy': 'const l = K.slice().sort((a, b) => a - b); r[t] = l[a] + K[1];',
  'toSorted()': 'const l = K.toSorted((a, b) => a - b); r[t] = l[a] + K[1];',
  'its registers': 'r.sort((a, b) => a - b); r[t] += K[a];',
  'reverse()': 'K.reverse(); r[t] = K[a] + K[1];',
};
const bodies = (handler) => ['r[t] = a;', 'r[t] += r[a];', 'r[t] = r[t] * r[a] | 0;', 'out = r[a]; p = -1;', handler];
const READ = 'const t = c[p++], a = c[p++];';
const KINDS = {
  'a list of functions': (all) => [`const H = [${all.map((b) => `() => { ${READ} ${b} }`)}];`, 'H[c[p++]]();'],
  'a switch': (all) => [
    '',
    `const op = c[p++]; ${READ} switch (op) { ${all.map((b, n) => `case ${n}: { ${b} break; }`).join(' ')} }`,
  ],
  questions: (all) => [
    '',
    `const op = c[p++]; ${READ} ${all.map((b, n) => `if (op === ${n}) { ${b} }`).join(' else ')}`,
  ],
};
// r1 = (2 + r0) * table(0), and r0 * 3 is added to it
const CODE = [0, 1, 2, 1, 1, 0, 4, 2, 0, 2, 1, 2, 0, 3, 3, 2, 3, 0, 1, 1, 3, 3, 0, 1];
const scriptOf = (kind, handler, input) => {
  const [before, step] = KINDS[kind](bodies(handler));
  return `(function (c, input) { const K = [9, 2, 7, 4, 1], r = [input, 0, 0, 0], less = (a, b) => a - b;
    let p = 0, out; ${before} while (p >= 0) { ${step} } return out; })([${CODE}], ${input})`;
};

for (const kind of Object.keys(KINDS))
  for (const [how, handler] of Object.entries(HANDLERS))
    test(`a handler sorts a table: ${how}, ${kind}`, { skip }, async () => {
      const { reading, code } = await programIn(scriptOf(kind, handler, 7));
      assert.notEqual(reading.state, 'none', reading.why.join('; '));
      // An input in a function that sort() runs is not followed, and `less` comes from outside of the program.
      if (/^(by an input|with a function of the script)$/.test(how)) return assert.equal(reading.state, 'open');
      assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
      const { tried, same } = reading.trial;
      assert.ok(tried > 20 && same === tried, `${reading.why}\n${code}`);
    });
