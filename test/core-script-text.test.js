// The text of the script with the interpreter is the same in Rust as with sourceOf() of src/trial.js.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { answersOf, skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { wholeQuestion } from '../src/core.js';
import { findDispatch } from '../src/lift.js';
import { codesOf, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { sourceOf } from '../src/trial.js';

const skip = noCore || noHook;
const VM = `(function () {
  const code = [0, 5, 0, 7, 1, 2, 3, 0, 1, 0, 9, 1, 2, 4], stack = []; let p = 0;
  for (;;) {
    switch (code[p++]) {
      case 0: stack.push(code[p++]); break;
      case 1: stack.push(stack.pop() + stack.pop()); break;
      case 2: stack.push(stack.pop() * 3); break;
      case 3: stack.push(stack[0] - 1); break;
      case 4: return stack.pop();
    }
  }
})()`;
function inRust(records) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-source-'));
  try {
    const [question, steps] = ['question', 'steps'].map((name) => path.join(folder, name));
    writeFileSync(question, wholeQuestion(records));
    writeFileSync(steps, stepsOf(records));
    const [said] = answersOf('source', [{ question, steps }]);
    return typeof said === 'string' ? { why: said } : { source: said[0] };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const isSource = (r) => r.kind === 'ScriptCompiled';
const withNumber = (records, script) =>
  records.map((r) => (isSource(r) ? { ...r, fields: { ...r.fields, script } } : r));

for (const [name, source, change, expected] of [
  ['the script that was run, without a number', VM, (all) => all, { source: VM }],
  [
    'an interpreter that eval made',
    `const a = [1, 2].map((x) => x + 1); (0, eval)(${JSON.stringify(VM)});`,
    (all) => all,
    { why: 'the interpreter was made out of a text by the script itself' },
  ],
  [
    'a recording without texts',
    VM,
    (all) => all.filter((r) => !isSource(r)),
    { why: 'the recording does not hold the text of the script' },
  ],
  [
    'the text of another script',
    VM,
    (all) => withNumber(all, 99999),
    { why: 'the interpreter was made out of a text by the script itself' },
  ],
  [
    'a script with its number',
    VM,
    (all) => withNumber(all, all.find((r) => r.kind === 'FunctionCode').fields.script),
    { source: VM },
  ],
])
  test(name, { skip }, async () => {
    const [all] = await traceOf(source);
    const records = change(all);
    assert.deepEqual(sourceOf(records, { codes: codesOf(records), dispatch: findDispatch(records) }), expected);
    assert.deepEqual(inRust(records), expected);
  });
