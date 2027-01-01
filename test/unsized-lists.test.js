// A list of numbers that a function of the language writes into: set() and fill() read no length. If the script did not
// make it with `new Uint8Array(4)`, the recording does not say how long it is. It is as long as the last entry that was
// read at least, and where the program would need more than that, the reading says what is missing. It is no reason to
// find no VM.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
const scriptWith = (body, made = 'Uint8Array.from([0, 0, 0, 0])') => `const t = ${made};
function run(C, x) { let p = 0, r = [x, 0], n = 0; for (;;) { const op = C[p++], a = C[p++]; switch (op) {
  case 0: r[a] = r[a] + 1; break; case 1: ${body} break; case 2: r[a] = r[a] * 2; break;
  case 3: if (++n < 4) p = 0; break; case 4: return r.join(); } } }
run([0,0, 1,1, 2,0, 1,0, 3,0, 4,0], 5);`;
const readingOf = async (...of) => {
  const [records] = await traceOf(scriptWith(...of));
  const found = await vmOf(records);
  assert.ok(!found.isNone, JSON.stringify(found.reading));
  return { ...found.reading, source: found.script(1).source };
};

for (const [body, length] of [
  ['t.fill(a, 2); r[1] = t[2] + t[3];', 4],
  ['t.set([1, a], 1); r[1] = t[2];', 3],
])
  test(`it holds all that was read: ${body}`, { skip }, async () => {
    const { state, source } = await readingOf(body);
    assert.equal(state, 'fits'); // For other inputs nobody knows what lies behind the last entry that was read
    assert.match(source, new RegExp(`new Uint8Array\\(${length}\\)`));
  });
test('what is missing is said where the program needs more', { skip }, async () => {
  const { state, detail } = await readingOf('t.set([1, 2], 1); r[1] = t[1];');
  assert.equal(state, 'open');
  assert.match(detail, /^how long \w+ is, and then /);
});
test('a length that the script read is known, also behind such a call', { skip }, async () => {
  const { state, source } = await readingOf('t.set([1, 2], 1); r[1] = t[1] + t.length;');
  assert.equal(state, 'fits'); // Other inputs are not tried where a call gets entries that nobody read
  assert.match(source, /new Uint8Array\(4\)/);
});

// Nobody reads the length of these either, but the recording shows how they were made.
for (const body of [
  't.set([1, 2], 1); r[1] = t[r[0] & 3];',
  't[r[0] & 3] = 9; r[1] = t[3];',
  't.fill(a, 2); r[1] = t.join();',
])
  test(`a list is as long as it was made: ${body}`, { skip }, async () => {
    const { state, source } = await readingOf(body, 'new Uint8Array(4)');
    assert.match(source, /new Uint8Array\(4\)/);
    assert.match(state, /^(checked|fits)$/, source);
    assert.equal(runInNewContext(source), runInNewContext(scriptWith(body, 'new Uint8Array(4)')), source);
  });
