// An if that is no question stands in the else of another one: what obfuscators add most often.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const CASES = {
  'dead code beside the real one': "if (x) { a(); } else { if ('p' === 'q') { b(); } else { c(); } }",
  'an if that is always true': 'if (x) { a(); } else { if (!![]) { b(); } }',
  'without brackets around the call': 'if (x) a(); else { if (!![]) b(); }',
  'an if that asks after a call': 'if (x) { a(); } else { if (b(), c()) { a(); } }',
  'an if that is never true': "if (x) { a(); } else { if ('p' === 'q') { b(); } } c();",
  'a chain with dead code in the middle': "if (x) a(); else { if ('p' === 'q') b(); else { if (!x) c(); else b(); } }",
};
const ranIn = (code, x) => {
  const ran = [];
  const [a, b, c] = ['a', 'b', 'c'].map((name) => () => ran.push(name));
  vm.runInNewContext(code, { x, a, b, c });
  return ran.join();
};
for (const [name, source] of Object.entries(CASES)) {
  test(`only one branch runs after a clean-up: ${name}`, async () => {
    const { code } = await deobfuscate(source);
    for (const x of [true, false]) assert.equal(ranIn(code, x), ranIn(source, x), code);
  });
}
