// #556: a function that bind() made and an interpreter keeps, such as `see = a.join.bind(a, '-')`. The code calls the
// function itself, with what was bound to it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const FORMS = {
  'join of a list': ['const see = a.join.bind(a);', 'const s = see();', 's.length'],
  'join with a separator': ["const see = a.join.bind(a, '-');", 'const s = see();', 's.length'],
  'push of a list': ['const put = a.push.bind(a);', 'const s = put(h & 7);', 's'],
  'pop and push of a list': ['const put = a.push.bind(a), take = a.pop.bind(a);', 'put(h & 7); const s = take();', 's'],
  'bound twice': ['const put = a.push.bind(a).bind(null, 4);', 'const s = put(h & 7);', 's * a.length'],
  'a function that needs no object': [
    'const f = String.fromCharCode.bind(null);',
    'const s = f(65 + (h & 7));',
    's + 1',
  ],
  'call() of another one': ['const f = Function.prototype.call.bind(a.push);', 'const s = f(a, h & 7);', 's'],
  'made in the instruction': ['', 'const s = a.concat.bind(a, h)().length;', 's'],
  'a function of the script': ['const f = function (n) { return this.length + n; }.bind(a);', 'const s = f(h);', 's'],
};
const KINDS = {
  functions: (does) => `const H = [${does.map((one) => `() => { ${one} }`)}]; while (p < c.length) H[c[p++]]();`,
  switch: (does) =>
    `while (p < c.length) switch (c[p++]) { ${does.map((one, n) => `case ${n}: { ${one} break; }`).join(' ')} }`,
};
const scriptOf = ([before, does, gives], kind, x) => `(function (x) {
  const c = [0, 1, 2, 0, 3, 1, 1, 2, 0, 3], a = [x, 5];
  let p = 0, h = 0, k = 3;
  ${before}
  ${KINDS[kind]([`${does} h = h * 3 + ${gives};`, 'k = k * 3 + 1;', 'h = h * 7 + k;', 'h += x;'])}
  return h;
})(${x})`;
async function codeOf(script) {
  const { chosen, others } = await chooseVm((await traceOf(script))[0], resultOf);
  const { dispatch } = chosen ?? others[0];
  const lifted = lift((await traceOf(script, dispatch.fetch))[0]);
  return decompile(lifted, explain(lifted));
}

for (const [name, form] of Object.entries(FORMS))
  for (const kind of Object.keys(KINDS))
    test(`${name}, ${kind}`, { skip }, async () => {
      const { code, params } = await codeOf(scriptOf(form, kind, 6));
      const run = vm.runInNewContext(`(${code})`);
      for (const x of [6, 0, 12, -3]) {
        // The list is an input as well, and is made anew each time.
        const given = params.map(({ value }) => (value === 6 ? x : typeof value === 'object' ? [x, 5] : value));
        assert.equal(run(...given), vm.runInNewContext(scriptOf(form, kind, x)), `${x}\n${code}`);
      }
    });

test('a value that was calculated before it was bound does not become a constant', { skip }, async () => {
  const form = ['const put = a.push.bind(a, x * 2 + 1);', 'const s = put(h & 7);', 's'];
  const { code } = await codeOf(scriptOf(form, 'functions', 6));
  assert.doesNotMatch(code, /push\(13/, code);
});
test('one of several bound functions, looked up by a number of the program', { skip }, async () => {
  const form = ["const F = [a.join.bind(a, '-'), a.join.bind(a, '--')];", 'const s = F[k & 1]();', 's.length'];
  const { code } = await codeOf(scriptOf(form, 'functions', 6));
  const joins = new Set(code.match(/join\([^)]*\)/g));
  assert.ok(joins.size !== 1, `one of the two stands for both\n${code}`);
});
