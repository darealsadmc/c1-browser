// A trace says who called a function. A function that an error has ended calls nothing any more.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callEvents, callGraph } from '../src/call-trace.js';
import { run, skip } from './hook.js';

const THROWS = 'function a() { throw 1; } function b() { return 1; }';
async function callersOf(source, name) {
  const { recording } = await run(source, true, undefined, ['--calls']);
  const { edges } = callGraph(callEvents(recording.records));
  return edges.filter((e) => e.to.name === name).map((e) => e.from?.name ?? null);
}

for (const [how, source, todo] of [
  ['b()', `${THROWS} try { a(); } catch {} b();`],
  ['b through map, with no error before it', 'function a() {} function b() {} a(); [1].map(b);'],
  ['b through map', `${THROWS} try { a(); } catch {} [1].map(b);`, true],
  ['b through JSON.parse', `${THROWS} try { a(); } catch {} JSON.parse('1', b);`, true],
  ['b with more arguments', `${THROWS} try { a(); } catch {} b(1, 2, 3, 4, 5, 6);`, true],
])
  test(`after a caught error of a, the script calls ${how}`, { skip, todo: todo && 'trace command' }, async () => {
    assert.deepEqual(await callersOf(source, 'b'), ['']);
  });

test('a setter is not called by the function that failed before', { skip, todo: 'trace command' }, async () => {
  const source = `${THROWS} const o = { set size(v) {} }; try { a(); } catch {} o.size = 1;`;
  assert.deepEqual(await callersOf(source, 'set size'), ['']);
});
