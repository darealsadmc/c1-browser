// A program can name one register as 1 and as '1', in one instruction or in two.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'node:test';
import { skip } from './hook.js';
import { answer, read } from './one-instruction.js';

const REST = "2, 7, 1, 2, 2, 8, 7, 0, 2, 9, 8, '1', 2, 7, 9, 2, 3, 7";
const machine = (first, body) => `(function (a, b, d) {
  const c = [${first}, ${REST}], r = [a, b, d]; let p = 0;
  for (;;) switch (c[p++]) {
    case 1: { const t = c[p++], x = c[p++], y = c[p++]; ${body} break; }
    case 2: { const t = c[p++], x = c[p++], y = c[p++]; r[t] = r[x] * 3 + r[y]; break; }
    case 3: return r[c[p++]];
  }
})`;
const BODIES = {
  'read behind a write': 'r[x] = r[t] + 1; r[t] = r[y] * 2;',
  'written twice': 'r[x] = r[t] + 5; r[y] = r[y] * 2 + r[t];',
};
// The first instruction uses two registers, the second one with two names.
const FIRST = {
  'a number and its text': "1, 2, 0, 1, 1, 2, 1, '1'",
  'only one register': "1, 2, 1, '1', 1, 1, 2, '2'",
};
for (const [body, code] of Object.entries(BODIES))
  for (const [name, first] of Object.entries(FIRST)) {
    test(`a register is ${body}: ${name}`, { skip }, async () => {
      const source = machine(first, code);
      const inputs = [5, 6, 11];
      const found = await read(source, inputs);
      assert.equal(found.state, 'checked', String(found.why));
      const { code: program, params } = found.made;
      const values = params.map(({ value }) => (typeof value === 'number' ? value : [...inputs]));
      const given = vm.runInNewContext(`(${program})`)(...values);
      assert.equal(given, answer(source, inputs), program);
    });
  }
