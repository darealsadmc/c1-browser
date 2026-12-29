// Every call and return as the V8 hook writes them, in the test program, against what the script itself counted.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callEvents, callGraph, endsEarly, leavesOutBound, programsOf } from '../src/call-trace.js';
import { codesOf } from '../src/shadow.js';
import { run, skip } from './hook.js';

const calls = async (source, how = '--calls') => {
  const { recording, result } = await run(source, true, undefined, [how]);
  assert.deepEqual(recording.problems, []);
  return { events: [...callEvents(recording.records)], result };
};
const named = (graph, name) => {
  const { fn, ...numbers } = graph.functions.find((f) => f.fn.name === name);
  return numbers;
};

test('every call and return is there, with its caller', { skip }, async () => {
  const source = `
    function leaf(a, b) { return a + b; }
    function fails(n) { if (n % 2) throw new Error('odd'); return n; }
    function middle(n) { let s = 0; for (let i = 0; i < n; i++) { try { s += fails(i); } catch { s += leaf(i, 'x').length; } } return s; }
    function loops(n) { do { n--; } while (n); }
    class Point { constructor(x) { this.x = x; } }
    const outer = { run: function (n) { return [1, 2, 3].map(function each(v) { return leaf(v, n); }).length + new Point(5).x; } };
    loops(7), middle(10) + outer.run(2)`;
  const { events, result } = await calls(source);
  assert.equal(result, '38');
  const graph = callGraph(events);
  const numbers = (n) => ({ calls: n, returns: n, suspends: 0, fails: 0, open: 0 });
  assert.deepEqual(named(graph, 'leaf'), numbers(8));
  assert.deepEqual(named(graph, 'each'), numbers(3));
  assert.deepEqual(named(graph, 'middle'), numbers(1));
  assert.deepEqual(named(graph, 'loops'), numbers(1), 'a loop that goes back to the first bytecode is no call');
  assert.deepEqual(named(graph, 'fails'), { calls: 10, returns: 5, suspends: 0, fails: 5, open: 0 });
  assert.deepEqual(named(graph, 'run'), numbers(1), 'a function without a name of its own is called after its place');

  const edge = (from, to) => graph.edges.filter((e) => e.from?.name === from && e.to.name === to);
  const [byMap] = edge('run', 'each');
  assert.deepEqual([byMap.calls, byMap.direct, source.slice(byMap.at, byMap.at + 4)], [3, false, 'map(']);
  const [plain] = edge('middle', 'fails');
  assert.deepEqual([plain.calls, plain.direct, source.slice(plain.at, plain.at + 8)], [10, true, 'fails(i)']);

  const first = events.find((e) => e.do === 'call' && e.fn.name === 'leaf');
  assert.deepEqual([first.given, first.args], [2, [1, 'x']]);
  const point = events.find((e) => e.do === 'call' && e.fn.name === 'Point');
  assert.deepEqual([point.constructs, point.args], [true, [5]]);
  assert.deepEqual(events.at(-1), { thread: '1:1', after: null, do: 'returns', value: 38 });
});

test('generators and async functions say when they stand still', { skip }, async () => {
  const { events } = await calls(`
    function* three() { yield 1; yield 2; return 3; }
    async function waits() { await 1; return 'done'; }
    const got = [...three()]; waits()`);
  const graph = callGraph(events);
  const { calls: begun, returns, open } = named(graph, 'three');
  assert.deepEqual([begun, returns, open], [1, 1, 0]);
  const values = events.filter((e) => e.do === 'suspends' || e.do === 'returns').map((e) => e.value);
  assert.ok(values.includes('done') || events.some((e) => e.resumed), 'it goes on after await');
});

test('calls of built-in functions, with what they were given and gave', { skip }, async () => {
  const { events } = await calls(
    `function f(x) { try { null.x } catch {} try { JSON.parse('{') } catch {} return Math.floor(Math.sqrt(x)) + 'abc'.charCodeAt(1); } f(17)`,
    '--calls=all',
  );
  const natives = events
    .filter((e) => /native|gives/.test(e.do))
    .map((e) => [e.do, e.name ?? e.count ?? e.value, e.args]);
  assert.deepEqual(natives, [
    ['native', 'parse', ['{']],
    ['native fails', 1, undefined],
    ['native', 'sqrt', [17]],
    ['gives', Math.sqrt(17), undefined],
    ['native', 'floor', [Math.sqrt(17)]],
    ['gives', 4, undefined],
    ['native', 'charCodeAt', [1]],
    ['gives', 98, undefined],
  ]);
  assert.equal(events.at(-1).value, 102);
});

test('the program of a VM is copied when it is first read and when fresh code runs', { skip }, async () => {
  const source = `
    const program = new Uint8Array([1, 2, 1, 9, 9, 0]);
    function vm() { let pc = 0, sum = 0; for (;;) { const op = program[pc++]; if (op === 0) return sum; if (op === 2) program.set([1, 1], 3); sum += op; } }
    vm()`;
  const { recording } = await run(source, true, undefined, ['--steps']);
  const vm = [...codesOf(recording.records).values()].find((c) => c.name === 'vm');
  const fetch = [...vm.at.values()].find((i) => i.name === 'GetKeyedProperty');
  const traced = await run(source, true, undefined, ['--steps', `--fetch=${vm.start}.${fetch.offset}`]);
  const copies = programsOf(traced.recording.records);
  assert.deepEqual(
    copies.map((c) => [c.copy, c.fresh, c.type, c.length, c.elements]),
    [
      [0, null, 'u8', 6, [1, 2, 1, 9, 9, 0]],
      [1, 3, 'u8', 6, [1, 2, 1, 1, 1, 0]],
    ],
  );
});

test('code that a VM writes and never runs, or wipes, is copied at the end', { skip }, async () => {
  const vm =
    'function vm() { let pc = 0, sum = 0; for (;;) { const op = program[pc++]; if (!op) return sum; sum += op; } }';
  const copiesOf = async (source) => {
    const { recording } = await run(source, true, undefined, ['--steps']);
    const code = [...codesOf(recording.records).values()].find((c) => c.name === 'vm');
    const fetch = [...code.at.values()].find((i) => i.name === 'GetKeyedProperty');
    const traced = await run(source, true, undefined, ['--steps', `--fetch=${code.start}.${fetch.offset}`]);
    return programsOf(traced.recording.records).map((c) => [c.copy, c.fresh, c.unread, c.elements.join()]);
  };
  assert.deepEqual(
    await copiesOf(`const program = new Uint8Array([1, 2, 0, 0, 0]); ${vm} vm(); program.set([7, 8], 3);`),
    [
      [0, null, false, '1,2,0,0,0'],
      [1, 3, true, '1,2,0,7,8'],
    ],
  );
  // Nothing changed, so there is one copy.
  assert.equal((await copiesOf(`const program = [1, 2, 0]; ${vm} vm();`)).length, 1);
  // A buffer that grows, and one that is let go.
  assert.deepEqual(
    await copiesOf(
      `const b = new ArrayBuffer(3, { maxByteLength: 8 }); let program = new Uint8Array(b); program.set([4, 5]); ${vm}
       vm(); b.resize(5); program[4] = 9; program = null;`,
    ),
    [
      [0, null, false, '4,5,0'],
      [1, 3, true, '4,5,0,0,9'],
    ],
  );
});

test('a trace that became too long says that it ends early', { skip }, async () => {
  const source = 'function f(x) { return x; } let n = 0; for (let i = 0; i < 5000; i++) n += f(i); n';
  const whole = await run(source, true, undefined, ['--calls']);
  assert.equal(endsEarly(whole.recording.records), false);
  const { recording, result } = await run(source, true, undefined, ['--calls', '--max=1000']);
  assert.equal(result, String((5000 * 4999) / 2), 'the script goes on');
  assert.equal(endsEarly(recording.records), true);
  const { calls: seen } = named(callGraph(callEvents(recording.records)), 'f');
  assert.ok(seen > 10 && seen < 1000, String(seen));
});

test('a trace of an engine that leaves out bound built-in functions is known by its records', () => {
  assert.equal(leavesOutBound([{ kind: 'Calls' }]), true);
  assert.equal(leavesOutBound([{ kind: 'Build' }, { kind: 'Calls' }]), false);
});
