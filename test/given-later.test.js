// An input that the script calculated with, or put somewhere, before its VM begins is still an input.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// for (n = 4; n; n--) input = input * 3 + 1
const vm = (input) => `var r = [], at = 0, a, b;
  var code = [0, 1, 1, 4, 2, 0, 3, 3, 0, 1, 3, 1, -1, 4, 1, 4, 5, 0];
  while (true) switch (code[at++]) {
    case 0: r[0] = ${input}; break;
    case 1: a = code[at++]; r[a] = code[at++]; break;
    case 2: a = code[at++]; r[a] = r[a] * code[at++]; break;
    case 3: a = code[at++]; r[a] = r[a] + code[at++]; break;
    case 4: a = code[at++]; b = code[at++]; if (r[a]) at = b; break;
    case 5: return r[code[at++]];
  }`;
const inner = (before, input) => (v) => `(function (x) { ${before} return (function () { ${vm(input)} })(); })(${v})`;
const WAYS = {
  'as it was given': inner('', 'x'),
  'after a calculation': inner('var y = x ^ 85;', 'y'),
  'after a choice': inner('var y = x > 5000 ? 5077 : 3;', 'y'),
  'in a field that is set later': inner('var o = { n: 1 }; o.n = x;', 'o.n'),
  'in a global variable': inner('globalThis.kept = x;', 'globalThis.kept'),
  'after two calculations in a constant': inner('const a = x * 2, y = (a + 7) | 0;', 'y'),
  'after a branch with two ends': inner('var t; if (x > 5000) t = 5077; else t = 3; const y = t;', 'y'),
  'after a branch that sets it again': inner('var t = 3; if (x > 5000) t = 5077; const y = t;', 'y'),
  'after a choice between two of its variables': inner('var a = 5077, b = 3; const y = x > 5000 ? a : b;', 'y'),
  'after a switch': inner('var t; switch (x & 3) { case 0: t = 9; break; case 1: t = 5077; break; default: t = 3; } const y = t;', 'y'), // prettier-ignore
  'from a function that chooses': inner(
    'const pick = (n) => { if (n > 5000) return 5077; return 3; }, y = pick(x);',
    'y',
  ),
  'from a list that it was put into': inner(
    'const l = [x]; for (let n = 0; n < 3; n++) l.push(n); const y = l[0];',
    'y',
  ),
  'in a field that a branch sets': inner('const o = { n: 1 }; if (x > 5000) o.n = 5077; else o.n = 3;', 'o.n'),
  'in a field that a function in a branch sets': inner('const o = { n: 1 }, set = (p) => { p.n = 5077; }; if (x > 5000) set(o);', 'o.n'), // prettier-ignore
};
for (const [name, script] of Object.entries(WAYS)) {
  test(`the program has a parameter when the VM takes its input ${name}`, { skip }, async () => {
    const [records] = await traceOf(script(5077));
    const { chosen } = await chooseVm(records, resultOf);
    assert.ok(chosen);
    const { code, params } = decompile(chosen.lifted, chosen.explained);
    assert.equal(params.length, 1, code);
  });
}

// What a script writes down for itself is no input, also where a branch or a loop stands before it.
const NAMED = {
  'a constant': ['var K = 7;', 'K'],
  'a table of constants': ['var T = { K: 7 };', 'T.K'],
  'a constant behind an early end': ['if (x === undefined) return 0; var K = 7;', 'K'],
  'a constant behind a check that throws': ["if (x < 0) throw new Error('no'); var K = 7;", 'K'],
  'a constant behind a branch': ['var n = 0; if (x > 5000) n++; var K = 7;', 'K'],
  'a constant behind a loop': ['var n = 0; while (n < 3) n++; var K = 7;', 'K'],
  'a table behind a branch': ['var n = 0; if (x > 5000) n++; var T = { K: 7 };', 'T.K'],
};
for (const [name, [before, read]] of Object.entries(NAMED)) {
  test(`${name} is no parameter`, { skip }, async () => {
    const [records] = await traceOf(inner(before, `x + ${read}`)(5077));
    const { chosen } = await chooseVm(records, resultOf);
    assert.ok(chosen);
    const { code, params } = decompile(chosen.lifted, chosen.explained);
    assert.equal(params.length, 1, code);
    assert.match(code, /\+ 7\b/);
  });
}

// Read once from one end to the other: whether something went in decides if it is a VM at all.
const straight = (input) => `var stack = [], at = 0, code = [0, 1, 2, 2, 1, 3, 3, 1, 4, 2, 4];
  while (true) switch (code[at++]) {
    case 0: stack.push(${input}); break;
    case 1: stack.push(code[at++]); break;
    case 2: stack.push(stack.pop() + stack.pop()); break;
    case 3: stack.push(stack.pop() * stack.pop()); break;
    case 4: return stack.pop();
  }`;
const ZEROS = {
  'a calculation gave': `var y = x ^ 85; ${straight('y')}`,
  'a calculation gave, in a function around it': `var y = x ^ 85; return (function () { ${straight('y')} })();`,
  'a choice gave': `var y = x > 9 ? 0 : 4; ${straight('y')}`,
  'a branch gave': `var y; if (x > 9) y = 0; else y = 4; ${straight('y')}`,
};
for (const [name, body] of Object.entries(ZEROS)) {
  test(`a VM is not refused when it takes a 0 that ${name}`, { skip }, async () => {
    const [records] = await traceOf(`(function (x) { ${body} })(85)`);
    const reading = readingOf(await chooseVm(records, resultOf));
    assert.equal(reading.state, 'fits', reading.candidates[0]?.dropped);
    // It was worked out before the VM began
    assert.match(reading.why.join(), /no other input: the program takes something that does not come straight/);
    if (/choice|branch/.test(name)) assert.match(reading.why.join(), /was chosen before it ran/);
  });
}

test('a program that takes nothing from outside does not count as fitting', { skip }, async () => {
  const [records] = await traceOf(`(function () { ${vm('7')} })()`);
  const reading = readingOf(await chooseVm(records, resultOf));
  assert.equal(reading.state, 'fixed');
  assert.match(reading.why[0], /takes nothing from outside, gives the same each time/);
});
