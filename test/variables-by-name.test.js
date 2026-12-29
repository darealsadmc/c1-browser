// Where a direct eval could add variables, V8 looks outer ones up by name. The trace names no context for that.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const SCRIPTS = {
  'reads an outer variable beside an eval': `function f(t) { const g = function () { return eval(t); }; return g(); } f("7");`,
  'writes into an outer list what an eval gives': `const H = []; function f(t) { let n = 0; const g = function () { H[n] = eval(t); n++; return typeof n; }; g(); return g(); } f("1");`,
  'asks for the type of an outer variable': `function f(t) { let n = 5; return (function () { eval(t); return typeof n + typeof t; })(); } f("var k = 1");`,
  'has no other steps behind it': `function f(t) { let n = 5; return (function () { eval(t); n = n + 1; return n * 2; })(); } f("var k = 1");`,
}; // prettier-ignore

for (const [name, script] of Object.entries(SCRIPTS)) {
  test(`a function that ${name} can be read to the end`, { skip }, async () => {
    const [records] = await traceOf(script);
    const shadow = new Shadow(records, {});
    shadow.run(stepsOf(records));
    assert.ok(shadow.steps > 20);
    assert.deepEqual([...shadow.unhandled], []);
  });
}
