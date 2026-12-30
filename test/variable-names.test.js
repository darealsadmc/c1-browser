// Variables of an interpreter that closures share keep the name that its script gave them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { expected, source } from './closure-vm.js';
import { run, skip } from './hook.js';

test('names of the script stand in the decompiled code, short ones do not', { skip }, async () => {
  const { recording, result } = await run(source(5), true, null, ['--steps']);
  // Only the hook in the browser writes the names yet, so here they are added in its form: slot and name, in order.
  const names = ['program', 'registers', 'total', 'position', 'Q'].map((name, n) => [n + 2, name]);
  const named = { kind: 'ContextNames', fields: { object: 3, value: JSON.stringify(names) } };
  const lifted = lift([...recording.records, named]);
  const explained = explain(lifted);
  assert.equal(explained.score.explained, explained.score.opcodes);
  const { code } = decompile(lifted, explained);
  assert.match(code, /\btotal \+= /, code);
  assert.doesNotMatch(code, /\bQ\b|\bposition\b/, code);
  assert.equal(result, expected(5));
  assert.equal(new Function(`return ${code}`)()(7), expected(7));
});

// V8 lists `this` and `arguments` too, when an arrow function uses those of the function around it.
const AWKWARD = [['this', 'arguments'], ['eval', 'undefined'], ['static', 'let'], ['stopped', 'vm']]; // prettier-ignore
test('names that would break the code are not taken', { skip }, async () => {
  const { recording } = await run(source(5), true, null, ['--steps']);
  for (const [total, q] of AWKWARD) {
    const names = ['program', 'registers', total, 'position', q].map((name, n) => [n + 2, name]);
    const named = { kind: 'ContextNames', fields: { object: 3, value: JSON.stringify(names) } };
    const lifted = lift([...recording.records, named]);
    const { code } = decompile(lifted, explain(lifted));
    assert.equal(new Function(`'use strict'; return ${code}`)()(7), expected(7), code);
  }
});
