// The number of the next instruction is read by the one before it: it is kept in a variable, or the handler calls the
// next one with it (finding 130).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip } from './hook.js';

// Six times: x = ((x * 3 + 7) & 65535) ^ 21
const PROGRAM = [0, 1, 6, 1, 0, 3, 2, 0, 7, 3, 0, 65535, 4, 0, 21, 2, 1, -1, 5, 1, 3, 6, 0];
const HANDLERS = [
  'const a = c[p++]; r[a] = c[p++];',
  'const a = c[p++]; r[a] = r[a] * c[p++];',
  'const a = c[p++]; r[a] = r[a] + c[p++];',
  'const a = c[p++]; r[a] = r[a] & c[p++];',
  'const a = c[p++]; r[a] = r[a] ^ c[p++];',
  'const a = c[p++]; if (r[a]) p = c[p]; else p++;',
];
const LAST = 'return r[c[p++]];';
const inFunction = (x, body) =>
  `(function (x) { const c = ${JSON.stringify(PROGRAM)}, r = [x]; let p = 0; ${body} })(${x})`;
const FORMS = {
  'kept in a variable': (x) => {
    const cases = HANDLERS.map((h, n) => `case ${n}: { ${h} o = c[p++]; break; }`);
    return inFunction(x, `let o = c[p++]; while (true) switch (o) { ${cases.join(' ')} case 6: ${LAST} }`);
  },
  'the handler calls the next one': (x) => {
    const list = [...HANDLERS.map((h) => `function () { ${h} return H[c[p++]](); }`), `function () { ${LAST} }`];
    return inFunction(x, `const H = [${list.join(', ')}]; return H[c[p++]]();`);
  },
};
const run = (source) => (0, eval)(source); // Our own code, see above

for (const [name, form] of Object.entries(FORMS)) {
  test(`the next opcode is read by the instruction before: ${name}`, { skip }, async () => {
    const [records] = await traceOf(form(12345));
    const vm = await vmOf(records);
    assert.equal(vm.reading.state, 'checked');
    assert.equal(vm.about.score.stepsExplained, vm.about.score.steps);
    const { source } = vm.script(1);
    assert.ok(source.includes('12345'));
    for (const x of [0, 1, 77, -5, 65535, 1e6]) assert.equal(run(source.replaceAll('12345', x)), run(form(x)));
  });
}
