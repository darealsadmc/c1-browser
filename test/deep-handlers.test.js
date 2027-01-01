// Handlers that go far deeper or round more often than anybody writes by hand, as a generator makes them. The core
// runs as WASM, as in C1, where the stack is small.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenTrace } from '../src/open-vm.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const options = { skip: noHook || noCore, timeout: 300_000 };
const PROGRAM = [1, 5, 2, 3, 4, 1, 9, 3, 2, 4, 1, 7, 3];
/** A VM whose third instruction does this with its two registers */
const vmWith = (body, before = '') => `${before} (function (c, x) { const r = [x, 1]; let p = 0;
  while (p < c.length) switch (c[p++]) { case 1: r[0] = r[0] + c[p++] | 0; break; case 2: r[1] = r[1] ^ r[0]; break;
    case 3: ${body} break; case 4: r[0] = r[0] * 3 | 0; break; }
  return r[0] + ',' + r[1]; })([${PROGRAM}], 6)`;
async function open(source) {
  const [records] = await traceOf(source);
  const vm = await new OpenTrace(records).choose({ runScript: resultOf });
  const { reading, score } = vm.about;
  assert.equal(reading.state, 'checked', reading.why?.join('; '));
  // A long result is cut for a person.
  assert.ok(`"${(0, eval)(source)}"`.startsWith(reading.detail.replace(/…$/, '')), reading.detail);
  assert.equal(score.explained, score.opcodes);
  return vm.code(1).lines.map(({ text }) => text);
}
const many = (count, write, sign = ' ') => Array.from({ length: count }, (_, n) => write(n)).join(sign);
const other = (n) => n + 1e6; // No register is ever this

const DEEP = {
  'conditions joined by or': vmWith(`r[1] = ${many(3000, (n) => `r[0] === ${other(n)}`, ' || ')} ? 1 : 2;`),
  'conditions joined by and': vmWith(`r[1] = ${many(1000, (n) => `r[0] !== ${other(n)}`, ' && ')} ? 1 : 2;`),
  'conditions in each other': vmWith(`${many(300, (n) => `if (r[0] !== ${other(n)}) {`)} r[1]++; ${'}'.repeat(300)}`),
  'functions in each other': vmWith(`r[1] = (${'() => '.repeat(300)}r[0])${'()'.repeat(300)};`),
  'a function that calls itself': vmWith('r[1] = deep(3000);', 'const deep = (n) => (n ? deep(n - 1) + 1 : 0);'),
  'a text of many pieces': vmWith(`r[1] = ${many(2000, (n) => `'${n}' + `, '')} r[0];`),
};
for (const [name, source] of Object.entries(DEEP)) test(name, options, () => open(source));

// The rounds of a loop are written out only if they are few.
for (const rounds of [5, 50, 3000, 20_000])
  test(`a loop of ${rounds} rounds in an instruction`, options, async () => {
    const body = `for (let i = 0; i < ${rounds}; i++) r[1] = (r[1] ^ i) + r[0] | 0;`;
    const lines = await open(vmWith(body));
    assert.equal(lines.filter((line) => line.includes(`< ${rounds}`)).length, rounds < 10 ? 0 : 3, lines.join('\n'));
    assert.ok(Math.max(...lines.map((line) => line.length)) < 400, 'a line that nobody can read');
  });
