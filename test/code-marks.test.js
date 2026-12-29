// What was recorded at which character of a script.
import assert from 'node:assert/strict';
import test from 'node:test';
import { marksOf } from '../src/code-marks.js';
import { Places } from '../src/places.js';

const CODE = 'function read(){return screen.width}function main(){read();read()}main()';
const at = (words, n = 0) => {
  let from = -1;
  for (let k = 0; k <= n; k++) from = CODE.indexOf(words, from + 1);
  return from;
};
const rangeOf = { '': [0, 71], read: [0, 36], main: [36, 65] };
const frame = (fn, offset, script = 1) => ({ script, fn, line: 1, column: offset + 1, range: rangeOf[fn] });
const event = (id, stack, more) => ({ id, kind: 'take', how: 'read', name: 'Screen.width', value: '9', stack, who: stack[0], ...more }); // prettier-ignore
const places = new Places(CODE);

test('calls, callees and callers stand at their characters, and equal texts count together', () => {
  const width = at('width');
  const [first, second] = [at('read()', 1), at('read()', 2)];
  const top = (script) => frame('', at('main()', 1), script);
  const stack = (site, script) => [frame('read', width, script), frame('main', site, script), top(script)];
  const items = [
    event(1, stack(first)),
    event(2, stack(second), { count: 2 }),
    event(3, stack(first, 4)),
    event(4, stack(first), { how: 'was answered' }), // Nobody was running then
    { id: 5, kind: 'run', ms: 2, count: 3, who: top(1), stack: [top(1)] },
    event(6, [{ script: 9, fn: 'far', line: 1, column: 1 }]),
  ];
  const marks = marksOf(items, new Map([[1, places], [4, places]])); // prettier-ignore
  assert.deepEqual(marks.sites, [
    { at: width, events: [{ kind: 'take', op: 'get', target: 'Screen.width', calls: 4, n: 3, id: 3 }] },
  ]);
  assert.deepEqual(
    marks.calls.map((c) => [c.at, c.to.map((t) => [t.who.fn, t.n])]),
    [[first, [['read', 2]]], [second, [['read', 1]]], [at('main()', 1), [['main', 3]]]], // prettier-ignore
  );
  assert.deepEqual(
    marks.functions.map((f) => [f.at, f.who.fn, f.n, f.ms, f.runs, f.from.map((c) => c.n)]),
    [[0, 'read', 3, 0, 0, [2, 1]], [0, '', 3, 2, 3, []], [36, 'main', 3, 0, 0, [3]]], // prettier-ignore
  );
});
