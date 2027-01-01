// A handler catches what was thrown, and a function that it makes changes the caught variable. No bytecode writes what
// was caught into its place, and here the function is the first to look for it there. The JavaScript stops at it, so
// this is only asked of the core.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { givenBy, programIn } from './open-program.js';

const skip = noHook || noCore;
const ADDS = '.forEach((one) => { e += one; });';
const ROUNDS = 'for (let n = 0; n < 2; n++) try { throw n + y; } catch (e)';
const HANDLERS = {
  'used after it': `try { throw y; } catch (e) { x${ADDS} r[t] = e * 2; }`,
  'changed before it': `try { throw y; } catch (e) { e *= 3; x${ADDS} r[t] = e; }`,
  'given back by it': `try { throw y; } catch (e) { r[t] = x.map((one) => e += one)[1] + e; }`,
  'two of them': `try { throw y; } catch (e) { try { throw e + 1; } catch (d) { x.forEach((one) => { e += one; d += e; }); r[t] = e * 2 + d; } }`,
  'in each round of a loop': `let s = 0; ${ROUNDS} { x${ADDS} s = s * 3 + e; } r[t] = s;`,
  'in the first round': `let s = 0; ${ROUNDS} { (n ? [] : x)${ADDS} s = s * 3 + e; } r[t] = s;`,
  'in the second round': `let s = 0; ${ROUNDS} { (n ? x : [])${ADDS} s = s * 3 + e; } r[t] = s;`,
  'in a round that an input picks': `let s = 0; ${ROUNDS} { (n * 30 > y ? [] : x)${ADDS} s = s * 3 + e; } r[t] = s;`,
};
// 0 set, 1 add, 2 end, 3 the handler with the catch, 4 multiply
const CODE = [0, 1, 5, 3, 2, 0, 4, 1, 1, 2, 1, 1, 1, 0, 3, 3, 1, 1, 1, 1, 3, 2, 1];
const scriptOf = (handler, input) => `(function (c, input) {
  const r = [input, 0, 0, 0], x = [1, 2];
  let p = 0, out;
  const H = [() => { const t = c[p++]; r[t] = c[p++]; }, () => { const t = c[p++], a = c[p++], b = c[p++]; r[t] = r[a] + r[b]; },
    () => { out = r[c[p++]]; p = -1; }, () => { const t = c[p++], y = r[c[p++]]; ${handler} },
    () => { const t = c[p++], a = c[p++], b = c[p++]; r[t] = r[a] * r[b] | 0; }];
  while (p >= 0) H[c[p++]]();
  return out;
})([${CODE}], ${input})`;
// What the program takes: its first register or all of them, and the list that the function goes through
const GIVEN = { r0: (input) => input, mem: (input) => [input, 0, 0, 0], x: () => [1, 2] };
const INPUTS = [7, 0, 1, -3, 10, 2.5, 31, 400];

for (const [where, handler] of Object.entries(HANDLERS))
  test(`what was caught is changed by a function that the handler makes, ${where}`, { skip }, async () => {
    const { reading, code, params } = await programIn(scriptOf(handler, 7));
    assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
    const own = INPUTS.map((input) => vm.runInNewContext(scriptOf(handler, input)));
    const given = INPUTS.map((input) => params.map((name) => (GIVEN[name] ?? GIVEN.x)(input)));
    assert.deepEqual(givenBy(code, given), own, code);
  });
