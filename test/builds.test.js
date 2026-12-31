// Interpreters that are built in different ways, see docs/VM-MAP.md. The code behind a result does not depend on how
// the interpreter works, so it has to come out of each of them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildNames, buildOf } from '../bench/builds.js';
import { formAnswer } from '../bench/forms.js';
import { extract } from '../src/extract.js';
import { run, skip } from './hook.js';

// Its loop is not found, because the position and the values are bytes of the same memory.
const GAPS = new Set(['one memory of bytes']);

test('all kinds have the same program, also for a text without letters', () => {
  const answers = new Set(buildNames.map((name) => runInNewContext(buildOf(name, ''))));
  assert.equal(answers.size, 1, [...answers].join(', '));
});

for (const name of buildNames) {
  test(`every kind gives the right answer: ${name}`, () => {
    for (const text of ['a', 'hello world', 'é and ü'])
      assert.equal(runInNewContext(buildOf(name, text)), formAnswer(text), text);
  });
  test(`the calculation comes out of: ${name}`, { skip, todo: GAPS.has(name) }, async () => {
    const start = buildOf(name, '@').replace('run("@");', '');
    const source = `${start}const t = Date.now(); Symbol.for(String(run('hello ' + t)));`;
    const { recording } = await run(source, true, undefined, ['--steps']);
    const found = extract(recording.records, () => true);
    assert.ok(found.isRight, found.why);
    assert.deepEqual(found.lost, []);
    const made = (t) => runInNewContext(`(${found.code})`)(Object.fromEntries(found.given.map((i) => [i.name, t])));
    for (const t of [1234567890123, 98765, 7]) assert.equal(String(made(t)), String(formAnswer(`hello ${t}`)), `${t}`);
    assert.ok(found.code.split('\n').length < 12, found.code);
  });
}
