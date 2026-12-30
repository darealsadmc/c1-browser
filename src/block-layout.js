// Where the blocks of a flow graph go: from top to bottom, each one below those that lead to it, and the lines between
// them around the blocks and not through them. Only numbers go in and out, so it can be tested without a page.
import { backEdges, columnsOf } from './graph-layout.js';

const LANE = 14; // Width of a line that passes between two blocks
const SWEEPS = 12;
const STRAIGHT = { below: 14, above: 10 }; // A line leaves a block and comes to one upright

/**
 * nodes: [{ key, width, height }], the first one is the entry. edges: [{ from, to }].
 * Gives { places: key -> { x, y } of the upper left corner, lines: [{ edge, points, isBack }], width, height }. A line
 * leaves a block at its lower side and comes to the next one at its upper side. isBack: it leads up again, on a lane
 * beside the blocks.
 */
export function layoutBlocks(nodes, edges, { gapX = 24, gapY = 44 } = {}) {
  const keys = nodes.map((n) => n.key);
  const out = new Map(keys.map((k) => [k, []]));
  for (const e of edges) if (e.from !== e.to) out.get(e.from).push(e);
  const back = backEdges(keys, out);
  const isBack = (e) => e.from === e.to || back.has(e);
  const layer = columnsOf(keys, edges.filter((e) => !isBack(e))); // prettier-ignore
  const cells = new Map(nodes.map((n) => [n.key, { width: n.width, height: n.height, layer: layer.get(n.key) }]));
  const layers = [];
  for (const [key, cell] of cells) (layers[cell.layer] ??= []).push(key);

  // In every layer that a line passes it has a lane. One that leads back has them also beside the blocks at its ends.
  const near = { above: new Map(), below: new Map(), beside: new Map() };
  const add = (side, a, b) => near[side].set(a, [...(near[side].get(a) ?? []), b]);
  const chains = edges.map((edge, n) => {
    const isUp = isBack(edge);
    const [high, low] = isUp ? [edge.to, edge.from] : [edge.from, edge.to];
    const lanes = [];
    for (let l = cells.get(high).layer + !isUp; l < cells.get(low).layer + isUp; l++) {
      const lane = `lane ${n} ${l}`;
      cells.set(lane, { width: LANE, height: 0, layer: l, isLane: true });
      layers[l].push(lane);
      lanes.push(lane);
    }
    const chain = isUp ? lanes : [high, ...lanes, low];
    chain.slice(1).forEach((k, m) => {
      add('below', chain[m], k);
      add('above', k, chain[m]);
    });
    if (isUp) {
      add('beside', lanes[0], high);
      add('beside', lanes.at(-1), low);
    }
    return { edge, lanes, isUp };
  });

  order(layers, near);
  place(layers, cells, near, gapX);

  let top = 0;
  for (const list of layers) {
    const height = Math.max(...list.map((k) => cells.get(k).height));
    for (const k of list) Object.assign(cells.get(k), { y: top, room: height });
    top += height + gapY;
  }
  return finished({ nodes, cells, chains, bottom: top - gapY });
}

// Every layer in the order of the middle of its neighbours, in turns from above and from below.
function order(layers, { above, below, beside }) {
  const at = new Map();
  const number = (list) => list.forEach((k, n) => at.set(k, n));
  layers.forEach(number);
  const middle = (all) => (all[(all.length - 1) >> 1] + all[all.length >> 1]) / 2;
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const isDown = sweep % 2 === 0;
    const near = isDown ? above : below;
    for (const list of isDown ? layers : layers.toReversed()) {
      const wishOf = (k) => {
        const all = (near.get(k) ?? []).map((o) => at.get(o)).sort((a, b) => a - b);
        if (all.length) return middle(all);
        return beside.has(k) ? at.get(beside.get(k)[0]) + 0.6 : at.get(k);
      };
      const wish = new Map(list.map((k) => [k, wishOf(k)]));
      list.sort((a, b) => wish.get(a) - wish.get(b));
      number(list);
    }
  }
}

// `x` is the middle of a cell. Each one wishes to stand at the middle of its neighbours. Cells whose wishes are too
// near to each other move together to the mean of them, so no side is preferred.
function place(layers, cells, { above, below, beside }, gapX) {
  const spaceOf = (a, b) => {
    const [left, right] = [cells.get(a), cells.get(b)];
    return (left.width + right.width) / 2 + (left.isLane && right.isLane ? 0 : gapX);
  };
  const settle = (list, wishes) => {
    const offsets = [0];
    for (let n = 1; n < list.length; n++) offsets.push(offsets[n - 1] + spaceOf(list[n - 1], list[n]));
    const groups = [];
    for (const [n, wish] of wishes.entries()) {
      let group = { sum: wish - offsets[n], size: 1 };
      while (groups.length && groups.at(-1).sum / groups.at(-1).size > group.sum / group.size) {
        const last = groups.pop();
        group = { sum: last.sum + group.sum, size: last.size + group.size };
      }
      groups.push(group);
    }
    let n = 0;
    for (const { sum, size } of groups)
      for (const end = n + size; n < end; n++) cells.get(list[n]).x = sum / size + offsets[n];
  };
  for (const list of layers) settle(list, list.map(() => 0)); // prettier-ignore
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const isDown = sweep % 2 === 0;
    const near = isDown ? above : below;
    for (const list of isDown ? layers : layers.toReversed()) {
      const wishOf = (k) => {
        const all = near.get(k) ?? [];
        if (all.length) return all.reduce((sum, o) => sum + cells.get(o).x, 0) / all.length;
        const block = beside.has(k) && cells.get(beside.get(k)[0]);
        return block ? block.x + block.width / 2 + gapX : cells.get(k).x;
      };
      settle(list, list.map(wishOf)); // prettier-ignore
    }
  }
}

function finished({ nodes, cells, chains, bottom }) {
  // Lines that begin or end at the same block stand beside each other, in the order of where they go.
  const portsOf = (side, end) => {
    const ports = [];
    const all = chains.map((c, n) => ({ n, key: c.edge[side], toward: cells.get(end(c)).x }));
    for (const [key, list] of Map.groupBy(all, (p) => p.key)) {
      const { x, width } = cells.get(key);
      const step = Math.min(18, (width - 12) / list.length);
      list.sort((a, b) => a.toward - b.toward);
      list.forEach((p, n) => (ports[p.n] = x + (n - (list.length - 1) / 2) * step));
    }
    return ports;
  };
  const starts = portsOf('from', ({ edge, lanes, isUp }) => (isUp ? lanes.at(-1) : (lanes[0] ?? edge.to)));
  const ends = portsOf('to', ({ edge, lanes, isUp }) => (isUp ? lanes[0] : (lanes.at(-1) ?? edge.from)));

  const lines = chains.map(({ edge, lanes, isUp }, n) => {
    const [first, last] = [cells.get(edge.from), cells.get(edge.to)];
    const apart = isUp ? (n % 3) * 3 : 0; // So that two lines back do not lie on each other
    // A short block in a high layer: straight down to where the layer ends.
    const [low, high] = [first.y + first.room + STRAIGHT.below + apart, last.y - STRAIGHT.above - apart];
    const passed = lanes.flatMap((k) => {
      const { x, y, room } = cells.get(k);
      return [{ x, y }, { x, y: y + room }]; // prettier-ignore
    });
    if (isUp) {
      passed.reverse();
      passed.unshift({ x: passed[0].x, y: low });
      passed.push({ x: passed.at(-1).x, y: high });
    }
    const points = [
      { x: starts[n], y: first.y + first.height },
      { x: starts[n], y: low },
      ...passed,
      { x: ends[n], y: high },
      { x: ends[n], y: last.y },
    ];
    return { edge, points, isBack: isUp };
  });
  const all = lines.flatMap((l) => l.points);
  const sides = [...cells.values()].flatMap((c) => [c.x - c.width / 2, c.x + c.width / 2]);
  const xs = [...sides, ...all.map((p) => p.x)];
  const ys = all.map((p) => p.y);
  const left = xs.reduce((a, b) => Math.min(a, b), Infinity);
  const top = ys.reduce((a, b) => Math.min(a, b), 0);
  const round = (n) => Math.round(n * 2) / 2;
  const cornerOf = ({ key, width }) => {
    const { x, y } = cells.get(key);
    return [key, { x: round(x - width / 2 - left), y: round(y - top) }];
  };
  const moved = (p) => ({ x: round(p.x - left), y: round(p.y - top) });
  return {
    places: new Map(nodes.map(cornerOf)),
    lines: lines.map((l) => ({ ...l, points: l.points.map(moved) })),
    width: round(xs.reduce((a, b) => Math.max(a, b), left) - left),
    height: round(ys.reduce((a, b) => Math.max(a, b), bottom) - top),
  };
}
