// `${x}` in a handler. It is no String(x): a symbol throws an error there, and a list or an object is read whole.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip } from './hook.js';

const script = (does) => (x) => `(function (x) {
  const c = [1, 5, 2, 3, 1, 9, 2, 3, 1, 2, 2, 5, 3, 1, 12, 2, 5, 3, 1, 6, 2, 4], s = [];
  let p = 0, h = x;
  while (true) switch (c[p++]) {
    case 1: s.push(c[p++]); break;
    case 2: { const b = s.pop(), a = h; ${does} break; }
    case 3: h = h * 7 | 0; break;
    case 5: h = h ^ 85; break;
    case 4: return h;
  }
})(${x})`;
const FORMS = {
  'of one number': 'h = `${a}`.length * 100 + b;',
  'of two with letters between': 'const t = `${a}:${b}`; h = t.charCodeAt(1) * 9 + t.length + a;',
  'of a type': 'h = `<${typeof a}>`.length + a + b;',
  'of a list that is made there': 'h = `${[a, b]}`.length + a;',
  'inside of another': 'h = `(${`${b}-`}${a})`.charCodeAt(3) + a;',
  'as a number again': 'h = +`${a}` + b;',
  'of nothing': 'h = `${null}${void 0}`.length + a + b;',
};
const inputs = [6, 0, 41, -3, 1e6];
for (const [name, does] of Object.entries(FORMS))
  test(`a text in back quotes: ${name}`, { skip }, async () => {
    const make = script(does);
    const vm = await vmOf((await traceOf(make(6)))[0]);
    const { state, why } = vm.reading;
    assert.match(state, /^(checked|fits|assumed)$/, why.join('; '));
    const { code, params } = programOf(vm);
    for (const x of inputs) {
      const given = params.map(({ value }) => (value === 6 ? x : value));
      assert.equal((0, eval)(`(${code})`)(...given), (0, eval)(make(x)), `${x}\n${code}`);
    }
  });
