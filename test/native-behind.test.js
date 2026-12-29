// Built-in functions that a script calls through something else: bound, behind a Proxy, or both. The trace names the
// function that runs, with the arguments that it gets.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callEvents } from '../src/call-trace.js';
import { run, skip } from './hook.js';

// [name, receiver, arguments, how many it gets] of each call, and what came back. Without those that make a function.
async function natives(source) {
  const { recording, result } = await run(`(function () { ${source} })()`, true, undefined, ['--calls=all']);
  const calls = [...callEvents(recording.records)].filter((e) => e.do === 'native' && !/^(bind|Proxy)$/.test(e.name));
  return { result, calls: calls.map((e) => [e.name, plain(e.self), e.args.map(plain), e.given]) };
}
const plain = (v) => (v && typeof v === 'object' ? (v.text ?? Object.keys(v)[0]) : v);

test('a bound function brings its receiver and first arguments', { skip }, async () => {
  const { result, calls } = await natives(`
    const max = Math.max.bind(null, 7, 3).bind(null, 9);
    const at = String.prototype.charCodeAt.bind('AB');
    return max(1, 2) + at(1);`);
  assert.equal(result, '75');
  assert.deepEqual(calls, [
    ['max', null, [7, 3, 9, 1, 2], 5],
    ['charCodeAt', 'AB', [1], 1],
  ]);
});

test('of many bound arguments the first eight are kept, and all are counted', { skip }, async () => {
  const { result, calls } = await natives(`
    const max = Math.max.bind(null, 1, 2, 3, 4, 5, 6);
    return max(7, 8, 9, 10);`);
  assert.equal(result, '10');
  assert.deepEqual(calls, [['max', null, [1, 2, 3, 4, 5, 6, 7, 8], 10]]);
});

test('new on a bound function', { skip }, async () => {
  const { calls } = await natives('const Made = Array.bind(null, 1); return new Made(2).length;');
  assert.deepEqual(
    calls.map(([name, , ...rest]) => [name, ...rest]),
    [['Array', [1, 2], 2]],
  );
});

test('a Proxy hands the call on, unless it has a trap', { skip }, async () => {
  const { result, calls } = await natives(`
    const abs = new Proxy(Math.abs.bind(null), { get: () => 5 });
    const own = new Proxy(Math.abs, { apply: () => 30 });
    const inherited = new Proxy(Math.abs, Object.create({ apply: () => 400 }));
    const empty = new Proxy(Math.sqrt, { apply: undefined });
    return abs(-2) + own(-2) + inherited(-2) + empty(4);`);
  assert.equal(result, '434');
  assert.deepEqual(
    calls.filter(([name]) => name !== 'create'),
    [
      ['abs', null, [-2], 1],
      ['sqrt', undefined, [4], 1],
    ],
  );
});

test('a Proxy that is revoked calls nothing', { skip }, async () => {
  const { result, calls } = await natives(`
    const { proxy, revoke } = Proxy.revocable(Math.abs, {});
    revoke();
    try { return proxy(-1); } catch (e) { return e.name; }`);
  assert.equal(result, 'TypeError');
  assert.ok(!calls.some(([name]) => name === 'abs'));
});
