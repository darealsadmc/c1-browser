// A list of numbers from outside that a function of the language writes into: set() and fill() read no length, so the
// recording does not say how long the list is. It is as long as the last entry that was read at least, and where the
// program would need more than that, the reading says what is missing. It is no reason to find no VM.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
const scriptWith = (body) => `const t = new Uint8Array(4);
function run(C, x) { let p = 0, r = [x, 0], n = 0; for (;;) { const op = C[p++], a = C[p++]; switch (op) {
  case 0: r[a] = r[a] + 1; break; case 1: ${body} break; case 2: r[a] = r[a] * 2; break;
  case 3: if (++n < 4) p = 0; break; case 4: return r.join(); } } }
run([0,0, 1,1, 2,0, 1,0, 3,0, 4,0], 5);`;
const readingOf = async (body) => {
  const [records] = await traceOf(scriptWith(body));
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
