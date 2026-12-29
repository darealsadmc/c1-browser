// Calls of built-in functions that a script makes in other ways than by their name, counted beside what it did.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callEvents } from '../src/call-trace.js';
import { run, skip } from './hook.js';

for (const [how, first, call, times, todo] of [
  ['in a hot loop', '', 'Math.imul(i, 31)', 60000],
  ['with call', '', 'Math.floor.call(null, i)', 5],
  ['with apply', '', 'Math.max.apply(null, [i, 2])', 5],
  ['with Reflect.apply', '', 'Reflect.apply(Math.min, null, [i, 1])', 5],
  ['as a bound function', 'const f = Math.sqrt.bind(null);', 'f(i)', 5, true],
  ['through a Proxy', 'const f = new Proxy(Math.abs, {});', 'f(i)', 5, true],
])
  test(`every call of a built-in function: ${how}`, { skip, todo: todo && 'Math functions' }, async () => {
    const source = `(function () { ${first} let s = 0; for (let i = 0; i < ${times}; i++) s += ${call}; return s; })()`;
    const { recording } = await run(source, true, undefined, ['--calls=all']);
    const natives = [...callEvents(recording.records)].filter((e) => e.do === 'native');
    assert.equal(natives.length, times + (first ? 1 : 0));
  });
