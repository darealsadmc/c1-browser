// What an instruction does becomes statements in the order in which it did it. #598: an error that no call threw has no
// variable in the code. #599: what was taken off a list before a call stays pop(), and calls stay statements.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm } from '../src/candidates.js';
import { blocksOf, decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { Places } from '../src/flow.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

async function codeOf(script) {
  const { chosen, others } = await chooseVm((await traceOf(script))[0], resultOf);
  const { dispatch } = chosen ?? others[0];
  const lifted = lift((await traceOf(script, dispatch.fetch))[0]);
  return decompile(lifted, explain(lifted));
}

// ---- Errors of a call and of another operation, caught by one handler
const CATCHING = {
  'a write into nothing': 'const k = decodeURIComponent(x[C[p++]]); y[k].z = 4; r[2] = 5;',
  'a write into nothing before the call': 'y[x[C[p++]]].z = 4; r[2] = decodeURIComponent(x[1]).length;',
  'a write behind two calls': 'const k = decodeURIComponent(x[C[p++]]), m = escape(k); y[m].z = 4; r[2] = 5;',
};
for (const [name, body] of Object.entries(CATCHING))
  test(`${name} makes no input of the program`, { skip }, async () => {
    const { code, params } = await codeOf(`(function (y, ...x) {
      const C = [2, 0, 3, 3, 2, 2, 1, 3, 3, 2, 2, 2, 3, 3, 2, 2, 0, 3, 3, 2, 4], r = [0, 0, 0, 0];
      let p = 0;
      for (;;)
        switch (C[p++]) {
          case 1: r[C[p++]] = C[p++]; break;
          case 2: try { ${body} } catch { r[2] = 7; } break;
          case 3: { const d = C[p++]; r[d] = r[d] * 10 + r[C[p++]]; break; }
          case 4: return r[3];
        }
    })({ a: { z: 1 } }, 'a', '%', 'b')`);
    assert.deepEqual(
      params.map((one) => one.name).filter((one) => /^t\d/.test(one)),
      [],
      code,
    );
    const helpers = new Set(code.match(/\bt\d+\b/g));
    for (const one of helpers) assert.match(code, new RegExp(`\\b${one} = `), `nothing gives ${one} a value\n${code}`);
  });

// ---- A list that is an input, and a call whose result decides
const DECODED = 'let c; try { c = decodeURIComponent(a > 20 ? "%" : "ab").length; } catch { c = 9; }';
const TAKING = {
  'two before the call': `const a = s.pop(), b = s.pop(); ${DECODED} h += c * 100 + (b | 0);`,
  'only taken off before the call': `s.pop(); s.pop(); const a = k; ${DECODED} h += c;`,
  'one before, one behind it': `const a = s.pop(); ${DECODED} h += c * 100 + (s.pop() | 0);`,
};
const taking = (handler, list) => `(function (s) {
  const c = [0, 1, 2, 0, 1, 0, 2, 3], H = [
    () => { ${handler} },
    () => { k = k * 3 + 1; },
    () => { h = h * 7 + k; },
    () => { h = h * 5 + s.length; },
  ];
  let p = 0, h = 0, k = 3;
  while (p < c.length) H[c[p++]]();
  return h;
})(${JSON.stringify(list)})`;
for (const [name, handler] of Object.entries(TAKING))
  test(`${name}: the code takes as much off a shorter list`, { skip }, async () => {
    const first = [6, 5, 9, 14, 23, 5, 8, 40];
    const { code, params } = await codeOf(taking(handler, first));
    const run = vm.runInNewContext(`(${code})`);
    for (const list of [first, [9, 40, 7, 30], [30, 2, 40], [30, 40], [40], [3], []]) {
      const given = params.map(({ value }) => (typeof value === 'object' ? [...list] : value));
      assert.equal(run(...given), vm.runInNewContext(taking(handler, list)), `${JSON.stringify(list)}\n${code}`);
    }
  });

// ---- Without a trace: a function of the program runs on both sides of a question
test('two functions that run on the sides of a question stay statements', () => {
  const way = (answer, call) => {
    return { conditions: [[['var', 'x'], answer]], effects: [], calls: [], end: { go: 9, call } };
  };
  const written = [{ id: 3, pc: 3, ways: [way(true, 20), way(false, 30)] }];
  const { blocks } = blocksOf(written, new Places(new Set(), new Map()), () => assert.fail('nothing to keep'));
  const runs = blocks.flatMap((b) => b.body).filter((s) => s.fn !== undefined);
  assert.deepEqual(
    runs.map((s) => s.fn),
    [20, 30],
  );
  assert.ok(blocks.every((b) => b.body.every((s) => s.f[0] !== '?')));
});
