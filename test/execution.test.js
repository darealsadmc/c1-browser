import assert from 'node:assert/strict';
import test from 'node:test';
import { callGraph, executionTree, stackGroups } from '../src/execution.js';
import { layout } from '../src/graph-layout.js';

// Every function has a place of its own in the text.
const startOf = (fn) => [parseInt(fn, 36), parseInt(fn, 36) + 9];
const frame = (fn, line, column, script = 1) => ({ script, url: `https://a.example/${script}.js`, fn, line, column, range: startOf(fn) }); // prettier-ignore
let sequence = 0;
const event = (id, stack, more = {}) => ({ id, at: 1000 + id, kind: 'take', how: 'read', name: 'Screen.width', stack, who: stack[0], task: '7:1:1', mark: [7, 1, ++sequence], why: [{ what: 'a script read Screen.width' }, { what: 'called from' }, { what: 'a timer went off' }, { what: 'set a 5 ms timer', who: frame('boot', 1, 1) }], ...more }); // prettier-ignore

// main calls collect at 10:5 (two reads), then send at 11:5 (one request).
const main = (line) => frame('main', line, 5);
const items = [
  event(1, [frame('collect', 20, 3), main(10)]),
  event(2, [frame('collect', 21, 3), main(10)], { count: 2 }),
  event(3, [frame('sendIt', 30, 3), main(11)], { kind: 'send', how: undefined, name: undefined, url: 'https://b.example/', sent: 40, mark: undefined, asked: [7, 1, ++sequence] }), // prettier-ignore
  event(4, [frame('other', 5, 1, 2)], { task: '7:1:2' }),
  { id: 5, at: 1004, kind: 'run', ms: 2.5, task: '7:1:1', stack: [main(1)], mark: [7, 1, ++sequence] },
  event(6, [main(12)], { how: 'was answered' }),
];
const drawn = (rows) => rows.map((r) => `${' '.repeat(r.depth)}${{ task: r.reason, function: `${r.who?.fn}${r.from ? `@${r.from}` : ''}`, step: `${r.n}=${r.id}` }[r.type]}`); // prettier-ignore

test('steps are numbered in the order the thread wrote them, inside the functions that led to them', () => {
  const rows = executionTree(items);
  assert.deepEqual(drawn(rows), [
    'a timer went off',
    ' main',
    '  collect@10:5',
    '   1=1',
    '   2=2',
    '  sendIt@11:5',
    '   3=3',
    'a timer went off',
    ' other',
    '  4=4',
  ]);
  assert.deepEqual(rows.map((r) => r.size), [6, 5, 2, 0, 0, 1, 0, 2, 1, 0]); // prettier-ignore
  assert.deepEqual([rows[0].steps, rows[0].ms, rows[0].by.fn, rows[1].steps, rows[2].steps], [3, 2.5, 'boot', 3, 2]);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test('with a script the tree begins where that script comes in', () => {
  const outside = event(7, [frame('inner', 9, 9), frame('lib', 3, 3, 2), main(13)]);
  assert.deepEqual(drawn(executionTree([outside], { script: 2 })), [
    'a timer went off',
    ' lib',
    '  inner@3:3',
    '   1=7',
  ]);
  assert.deepEqual(executionTree([outside], { script: 9 }), []);
});

test('the graph counts events and not frames, also when a function calls itself', () => {
  const again = event(8, [frame('walk', 2, 2), frame('walk', 3, 3), frame('walk', 3, 3), main(14)]);
  const { nodes, edges } = callGraph([...items, again]);
  const name = (key) => nodes.find((n) => n.key === key).who.fn;
  assert.deepEqual(
    nodes.map((n) => [n.who.fn, n.steps, n.own, n.sends]),
    [['main', 4, 0, 1], ['collect', 2, 2, 0], ['sendIt', 1, 1, 1], ['other', 1, 1, 0], ['walk', 1, 1, 0]], // prettier-ignore
  );
  assert.deepEqual(
    edges.map((e) => [name(e.from), name(e.to), e.n, e.sites]),
    [['main', 'collect', 2, ['10:5']], ['main', 'sendIt', 1, ['11:5']], ['main', 'walk', 1, ['14:5']], ['walk', 'walk', 1, ['3:3']]], // prettier-ignore
  );
  const small = callGraph(items, { most: 1 });
  assert.deepEqual([small.nodes.length, small.edges.length, small.left], [1, 0, 3]);
});

test('events behind the very same stack are one group', () => {
  const twice = event(9, items[0].stack, { count: 4 });
  const groups = stackGroups([...items, twice]);
  assert.deepEqual(
    groups.map((g) => [g.events, g.calls, g.apis.length, g.sends, g.up]),
    [[[1, 9], 5, 1, [], 0], [[2], 2, 1, [], 0], [[3], 0, 0, [3], 40], [[4], 1, 1, [], 0]], // prettier-ignore
  );
});

test('callers are left of what they call, and boxes never lie on each other', () => {
  const nodes = [...'abcdefgh'].map((key) => ({ key }));
  const edges = ['ab', 'ac', 'bd', 'cd', 'de', 'eb', 'af', 'fg', 'gh', 'hh', 'ah'].map(([from, to]) => ({ from, to }));
  const { places, back, width, height } = layout(nodes, edges, { width: 100, height: 20, gapX: 50, gapY: 10 });
  assert.deepEqual([...back].map((e) => e.from + e.to), ['eb']); // prettier-ignore
  for (const e of edges)
    if (!back.has(e) && e.from !== e.to) assert.ok(places.get(e.from).x < places.get(e.to).x, e.from + e.to);
  const all = [...places.values()];
  for (const [n, p] of all.entries()) {
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + 100 <= width && p.y + 20 <= height);
    assert.ok(all.every((q, m) => m === n || q.x !== p.x || Math.abs(q.y - p.y) >= 30));
  }
  assert.deepEqual(layout([], []).places.size, 0);
});
