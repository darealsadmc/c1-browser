// Code of the program that no step reached comes from the copy of it, or from the text that holds it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { neverRan } from '../src/other-ways.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { run, skip } from './hook.js';

// The recorded input goes one way at each choice behind the loop. What the other sides do is only in the program.
const code = `function f(n, m) { let k = m * 3 - 1;
  for (let i = 0; i < 2; i++) { k = k + i; } if (n > 100) { n = n - 50 * m; k = k + 7; } else { n = n + k; }
  while (n > 40) { n = n - k * 2; if (k < 0) { n = 0; } } return n * 7 + k; }`;
const original = new Function(`return ${code}`)();
const inputs = [[5, 4], [200, 4], [101, 9], [3, 90], [500, 1]]; // prettier-ignore

for (const [name, options] of Object.entries({ list: {}, merged: { merged: true }, text: { inText: true } })) {
  test(`code that never ran is shown and right: ${name}`, { skip }, async () => {
    const source = compile(code, { seed: 3, ...options }).source(inputs[0]);
    const first = await run(source, true, null, ['--steps']);
    const { fetch } = findDispatch(first.recording.records);
    const { recording } = await run(source, true, null, ['--steps', `--fetch=${fetch.start}.${fetch.offset}`]);
    const lifted = lift(recording.records);
    const other = compile(code, { seed: 3, ...options }).source(inputs[4]);
    const others = [lift((await run(other, true, null, ['--steps'])).recording.records, { like: lifted })];
    const made = decompile(lifted, explain(lifted), { others });
    assert.doesNotMatch(made.code, /stopped/, made.code);
    const again = new Function(`return ${made.code}`)();
    for (const input of inputs) assert.equal(again(...input), original(...input), `${input}\n${made.code}`);
    // What was only read and never seen is told apart.
    assert.ok(made.listing.some((r) => r.count === 0));
  });
}

test(
  'the reading bytecode can be named by hand, and the vm command copies the program by itself',
  { skip },
  async (t) => {
    const source = compile(code, { seed: 3 }).source(inputs[0]);
    const { records } = (await run(source, true, null, ['--steps'])).recording;
    const found = findDispatch(records);
    const { start, offset } = found.fetch;
    assert.equal(findDispatch(records, { fetch: { start, offset } }).site, found.site);
    assert.equal(findDispatch(records, { fetch: { start, offset: offset + 1 } }), null);
    const { store, file } = desk(t);
    const { call } = harness(store);
    const shown = await call('vm', { recording: file('a.js', source), show: 'code' });
    assert.doesNotMatch(shown.code.text, /stopped\("never ran/);
    assert.match(shown.code.text, /\/\/ never ran/);
  },
);

test('the fields that such code writes are known by every name that the text says', () => {
  const source = `function never(box, k) {
    Object.assign(box, { 'a b': 1, plain: 2, 3: 4, [k]: 5, ['calculated']: 6 });
    box['by key'] = 7;
    box[k] = 8;
  }`;
  const records = [{ kind: 'ScriptCompiled', fields: { source, script: 1 } }];
  const codes = new Map([[1, { number: 1, script: 1, start: 0, end: source.length + 1 }]]);
  const { fields } = neverRan(records, codes);
  assert.deepEqual([...fields].sort(), ['3', 'a b', 'by key', 'calculated', 'plain']);
});
