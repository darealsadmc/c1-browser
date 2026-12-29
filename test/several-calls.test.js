// A script that calls its VM several times. The ways of all calls belong to one program, also when the interpreter
// makes the list of instructions anew each time. That is only so while the list is a copy that nobody changed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// 1: h = h * 31 + k   2: h ^= x   3: h *= 3   5: if x > k, go to   6: next round   7: h *= 7   4: the end
const LIST = '[1, 3, 5, 100, 12, 2, 3, 6, 5, 7, 12, 1, 4, 6, 4, 0, 6, 2]';
const scriptOf = ({ outside = '', list = `const c = ${LIST};` } = {}) => `${outside}
function f(x) {
  ${list}
  const regs = [x];
  let p = 0, h = 7, n = 0;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: h = h ^ regs[0]; break;
    case 3: n++; h = h * 3 | 0; break;
    case 5: { const k = c[p++], t = c[p++]; if (regs[0] > k) p = t; break; }
    case 4: return h;
    case 6: h = h + 1 | 0; if (n < 3) p = 1; break;
    case 7: h = h * 7 | 0; break;
  }
}`;
const NEW = [9, 200, 50, -4, 101, 100, 7, 8, 0, -1000];

async function decompiled(script, inputs) {
  const [records] = await traceOf(`${script}\n[${inputs.map((x) => `f(${x})`)}][0]`);
  const choice = await chooseVm(records, resultOf);
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const stop = () => {
    throw new Error('stopped');
  };
  const vm = new Function('stopped', `return ${code}`)(stop);
  const at = params.findIndex(({ value }) => value === inputs[0]);
  const real = new Function(`${script}\nreturn f`)(); // Our own code, see above
  const saysOf = (x) => {
    let gave;
    try {
      gave = vm(...params.map(({ value }, n) => (n === at ? x : value)));
    } catch {
      return 'stopped';
    }
    return gave === real(x) ? 'right' : 'wrong';
  };
  return { state: readingOf(choice).state, says: NEW.map(saysOf), code };
}

const SHARED = {
  'one list for all calls': { outside: `const c = ${LIST};`, list: '' },
  'a new list for each call': {},
};
for (const [name, form] of Object.entries(SHARED))
  test(`the ways of several calls are one program: ${name}`, { skip }, async () => {
    const one = await decompiled(scriptOf(form), [9]);
    assert.ok(one.says.includes('stopped') && !one.says.includes('wrong'), one.code);
    const all = await decompiled(scriptOf(form), [9, 200, -4]);
    assert.equal(all.state, 'checked');
    assert.deepEqual(new Set(all.says), new Set(['right']), all.code);
  });

const CHANGED = {
  'the input writes into it': `const c = ${LIST}; if (x < 0) c[12] = 7;`,
  'a function of the language changes it': `const c = ${LIST}; if (x < 0) c.splice(11, 2, 7, 7);`,
  'an entry that is worked out': `const c = [1, 3, 5, 100, 12, 2, 3, 6, 5, 7, 12, x < 0 ? 7 : 1, 4, 6, 4, 0, 6, 2];`,
  'another list for some inputs': `const c = x < 0 ? [1, 3, 5, 100, 12, 2, 3, 6, 5, 7, 12, 7, 4, 6, 4, 0, 6, 2] : ${LIST};`,
};
for (const [name, list] of Object.entries(CHANGED))
  test(`a list that is another one stays apart: ${name}`, { skip }, async () => {
    const { state, says, code } = await decompiled(scriptOf({ list }), [9, 200, -4]);
    assert.ok(!says.includes('wrong') || state !== 'checked', `${state}: ${says}\n${code}`);
    assert.notEqual(says[NEW.indexOf(-4)], 'right', 'its way belongs to the other list');
  });
