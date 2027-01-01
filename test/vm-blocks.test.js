// Where the blocks of a VM's program stand in the drawn graph. What is one block: core/src/view/blocks.rs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { layoutBlocks } from '../src/block-layout.js';
import { VmDesk } from '../src/vm-desk.js';
import { skip } from './hook.js';
import { LOOP, traceFile } from './vm-loop.js';

const isApart = (a, b) =>
  a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
// Whether a line between two points goes through the inside of a box.
const cuts = ([p, q], box) => {
  for (let t = 0; t <= 1; t += 0.02) {
    const [x, y] = [p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t];
    if (x > box.x + 1 && x < box.x + box.width - 1 && y > box.y + 1 && y < box.y + box.height - 1) return true;
  }
  return false;
};

test('no two blocks lie on each other, and no line goes through one', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 60; round++) {
    const size = 1 + random(40);
    const nodes = Array.from({ length: size }, (_, n) => ({
      key: `${n}`,
      width: 60 + random(400),
      height: 20 + random(200),
    }));
    const edges = nodes.flatMap(({ key }) =>
      Array.from({ length: random(4) }, () => ({ from: key, to: `${random(size)}` })),
    );
    const { places, lines, width, height } = layoutBlocks(nodes, edges);
    const boxes = nodes.map((n) => ({ ...n, ...places.get(n.key) }));
    for (const [n, a] of boxes.entries()) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= width + 1 && a.y + a.height <= height + 1);
      for (const b of boxes.slice(n + 1)) assert.ok(isApart(a, b), `${round}: ${a.key} on ${b.key}`);
    }
    assert.equal(lines.length, edges.length);
    for (const { edge, points } of lines) {
      const [from, to] = [edge.from, edge.to].map((k) => boxes.find((b) => b.key === k));
      const isOn = (p, box, y) => p.x >= box.x && p.x <= box.x + box.width && p.y === y;
      const isRight = isOn(points[0], from, from.y + from.height) && isOn(points.at(-1), to, to.y);
      assert.ok(isRight, `${round}: ${edge.from} -> ${edge.to}`);
      points.slice(1).forEach((q, k) => {
        for (const box of boxes)
          assert.ok(!cuts([points[k], q], box), `${round}: ${edge.from} -> ${edge.to} cuts ${box.key}`);
      });
    }
  }
});

const graphOf = async (t, script) => {
  const bytes = new Uint8Array(fs.readFileSync(await traceFile(t, script)));
  const read = async (q) => (q.startsWith('state') ? { parts: [{ number: 1, size: bytes.length }] } : bytes.slice(+q.split('/')[2]).buffer); // prettier-ignore
  const desk = new VmDesk(read, () => {});
  await desk.threads();
  await desk.open();
  const graph = desk.graph({ run: 1 });
  // As often as a block ran, so often something came to it.
  for (const b of graph.blocks) {
    const into = graph.edges.filter((e) => e.to === b.key).reduce((sum, e) => sum + e.n, 0);
    assert.equal(into + (b.key === graph.entry ? 1 : 0), b.count, b.key);
  }
  return { desk, graph, rows: desk.program({ run: 1 }).rows };
};

test('the graph of a traced VM', { skip }, async (t) => {
  const { desk, graph, rows } = await graphOf(t, LOOP);
  assert.equal(graph.entry, '0');
  assert.equal(graph.blocks.flatMap((b) => b.rows).length, rows.length);
  assert.equal(graph.edges.filter((e) => e.when).length, 2);
  assert.deepEqual([desk.moment({ n: 0 }).to, desk.moment({ n: 1 }).to], [3, 6]);
});

test('a side of a choice that never ran is in the graph', { skip }, async (t) => {
  const program = `function f(a) { let h = 7; for (let i = 0; i < 3; i++) h = h * a + i; if (h === 5) { h = h ^ 1234; } return h; }`;
  const { graph } = await graphOf(t, compile(program, { seed: 4 }).source([3]));
  const never = graph.blocks.filter((b) => !b.count);
  // Behind it stands an opcode that ran nowhere, so nobody can say what it does.
  assert.deepEqual(never.map((b) => b.rows.length), [1, 0]); // prettier-ignore
  assert.equal(graph.edges.filter((e) => !e.ran).length, 2);
  const edges = graph.edges.filter((e) => e.to === never[0].key);
  assert.deepEqual(edges.map((e) => [e.ran, e.n]), [[false, 0]]); // prettier-ignore
  assert.ok(graph.edges.some((e) => e.from === edges[0].from && e.ran && e.n === 1));
});
