// A program that leaves its result in a variable of the page, from inside of one of its own functions: nothing comes
// back from the interpreter, and the run that the script began writes nothing itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
// 1 a constant, 2 a variable of the page, 3 adds, 4 multiplies, 5 writes a variable of the page, 6 makes a function
// that begins at an address, 7 calls it, 8 returns. The program only calls its function, which starts at 5.
const INNER = [2, 0, 1, 7, 3, 1, 31, 4, 1, 9, 3, 2, 0, 1, 2, 4, 3, 5, 1, 8];
const scriptOf = ({ code = INNER, write = 'G[NAMES[C[p++]]] = S.pop();' }) => `globalThis.INPUT = 5;
(function (G) { const C = ${JSON.stringify([6, 5, 7, 8, 0, ...code])}, NAMES = ['INPUT', 'OUTPUT'];
  function run(p) { const S = [];
    while (true) switch (C[p++]) {
      case 1: S.push(C[p++]); break; case 2: S.push(G[NAMES[C[p++]]]); break;
      case 3: S.push(S.pop() + S.pop() | 0); break; case 4: S.push(Math.imul(S.pop(), S.pop())); break;
      case 5: ${write} break; case 6: { const at = C[p++]; S.push(() => run(at)); break; }
      case 7: S.pop()(); break; case 8: return; } }
  run(0); })(globalThis);`;
const readingOf = async (how) => {
  const [records] = await traceOf(scriptOf(how));
  const vm = await vmOf(records);
  return { ...vm.reading, code: programOf(vm).code };
};
test('what a function of the program writes into the page is compared', { skip, timeout: 120_000 }, async () => {
  const { state, why, detail, code } = await readingOf({});
  assert.ok(['checked', 'fits'].includes(state), `${state}: ${why.join('; ')}`);
  assert.equal(detail, '391');
  assert.match(code, /\["OUTPUT"\] =|\.OUTPUT =/);
});
