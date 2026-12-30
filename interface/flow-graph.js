// The program of a VM as a graph of its blocks: address, instruction and effect, the ways that were taken with how
// often, and those that never were. A click on an instruction goes to the next step there. The step that is open is
// marked, and the picture goes where it is.
import { layoutBlocks } from './block-layout.js';
import { count, el } from './format.js';
import { marked } from './known-names.js';
import { panZoom } from './pan-zoom.js';
import { svg } from './svg.js';

const LINE = 15;
const PAD = 6;
const MOST = { given: 24, does: 76 }; // Letters. The whole stands in the title
const READABLE = 0.35; // Farther away than this no letter can be read, so none is drawn
const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

// Where an instruction goes on is not said when that is the next one in its block.
function effectOf({ short }, next) {
  const end = `-> ${next?.id}`;
  return next && short.endsWith(end) ? short.slice(0, -end.length).replace(/;? $/, '') : short;
}

function linesOf({ rows: own }, rows, nameOf) {
  return own.map((k, n) => {
    const row = rows[k];
    const { id, opcode, given, does, explained, count: times } = row;
    const name = nameOf(opcode) ?? opcode;
    const texts = [id, name, cut(given.join(', '), MOST.given), cut(effectOf(row, rows[own[n + 1]]), MOST.does)];
    return { row, texts, explained, title: `${id}  ${name}  ${given.join(', ')}\n${does}\n${count(times)}×` };
  });
}
// The columns of a block are as wide as the longest text in each of them.
function sized(block, lines, letter) {
  if (!lines.length)
    return { width: Math.ceil(`${block.key}  never ran`.length * letter) + 2 * PAD, height: LINE + PAD };
  const wide = [0, 1, 2, 3].map((k) => Math.max(...lines.map(({ texts }) => texts[k].length)));
  const ends = [];
  let at = 0;
  for (const letters of wide) {
    ends.push(at);
    at += letters ? letters + 2 : 0;
  }
  const times = `${count(block.count)}×`;
  const isLong = lines[0].texts[3].length + times.length + 2 > wide[3];
  const letters = isLong ? Math.max(at - 2, ends[3] + lines[0].texts[3].length + 2 + times.length) : at - 2;
  return { ends, times, width: Math.ceil(letters * letter) + 2 * PAD, height: lines.length * LINE + PAD };
}

function box(block, { x, y }) {
  const { width, height } = block;
  const never = !block.count;
  const g = svg('g', {
    class: never ? 'box never' : 'box',
    transform: `translate(${x} ${y})`,
    'data-block': block.key,
  });
  g.append(svg('rect', { width, height, rx: 2 }));
  return g;
}
// The letters of a block. They are only there once it was in sight.
function write(g, { key, lines, ends, times, width, letter }) {
  const baseline = (n) => PAD / 2 + n * LINE + 11;
  if (!lines.length) {
    const why = 'Nothing went there, and the recording does not tell what it is';
    g.append(svg('text', { x: PAD, y: baseline(0), class: 'soft' }, `${key}  never ran`), svg('title', {}, why));
    return;
  }
  lines.forEach(({ row, texts, explained, title }, n) => {
    const column = (k, name) =>
      texts[k] && svg('tspan', { x: PAD + ends[k] * letter, ...(name && { class: name }) }, texts[k]);
    const text = svg('text', { y: baseline(n) });
    text.append(
      ...[column(0, 'soft'), column(1, 'op'), column(2, 'soft'), column(3, !explained && 'bad')].filter(Boolean),
    );
    const line = svg('g', { class: 'line', 'data-address': row.pc, 'data-off': !row.count });
    line.append(
      svg('rect', { x: 1, y: PAD / 2 + n * LINE, width: width - 2, height: LINE }),
      text,
      svg('title', {}, title),
    );
    g.append(line);
  });
  g.append(svg('text', { x: width - PAD, y: baseline(0), class: 'soft end' }, times));
}

function arrow({ edge, points, isBack }, hasChoice) {
  const { from, to, when, ran, n } = edge;
  const kind = ['edge', isBack && 'up', !ran && 'never'].filter(Boolean).join(' ');
  const d = points.map((p, k) => `${k ? 'L' : 'M'}${p.x} ${p.y}`).join('');
  const often = !ran ? 'never' : n === undefined ? 'taken' : `${count(n)}×`;
  const path = svg('path', { class: kind, d, 'marker-end': 'url(#flow-arrow)', 'data-from': from, 'data-to': to });
  path.append(svg('title', {}, [`${from} -> ${to}  ${often}`, when].filter(Boolean).join('\n')));
  if (!hasChoice || !ran || n === undefined) return [path];
  return [path, svg('text', { x: points[0].x + 4, y: points[0].y + 10, class: 'soft often' }, count(n))];
}

function draw(tracer, { graph, rows, nameOf, letter }, view) {
  const first = graph.blocks.find((b) => b.key === graph.entry);
  const blocks = [first, ...graph.blocks.filter((b) => b !== first)].filter(Boolean).map((block) => {
    const lines = linesOf(block, rows, nameOf);
    return { ...block, lines, letter, ...sized(block, lines, letter) };
  });
  const { places, lines, ...size } = layoutBlocks(blocks, graph.edges);
  const ways = Map.groupBy(graph.edges, (e) => e.from);
  const nodes = new Map(blocks.map((b) => [b.key, box(b, places.get(b.key))]));
  const world = svg('g', {}, ...lines.flatMap((l) => arrow(l, ways.get(l.edge.from).length > 1)), ...nodes.values());
  const head = { id: 'flow-arrow', viewBox: '0 0 6 6', refX: 6, refY: 3, markerWidth: 6, markerHeight: 6, markerUnits: 'userSpaceOnUse', orient: 'auto' }; // prettier-ignore
  const picture = svg('svg', { class: 'graph flow', role: 'img', 'aria-label': 'Flow graph of the program' });
  picture.append(svg('defs', {}, svg('marker', head, svg('path', { d: 'M0 0L6 3L0 6z' }))), world);

  const waiting = new Set(blocks);
  const sightOf = () => ({ width: picture.clientWidth / view.zoom, height: picture.clientHeight / view.zoom });
  const isInSight = ({ x, y }, { width, height }) => {
    const sight = sightOf();
    return x < view.x + sight.width && x + width > view.x && y < view.y + sight.height && y + height > view.y;
  };
  const moved = () => {
    if (view.zoom < READABLE || !waiting.size) return;
    let isMore = false;
    for (const b of waiting) {
      if (!isInSight(places.get(b.key), b)) continue;
      waiting.delete(b);
      write(nodes.get(b.key), b);
      isMore = true;
    }
    if (isMore) mark();
  };
  const chose = (target) => {
    const line = target.closest('.line');
    if (line && !('off' in line.dataset)) tracer.goAddress(Number(line.dataset.address));
  };
  const place = panZoom(picture, world, view, { chose, moved, least: 0.02 });

  const blockAt = new Map(blocks.flatMap((b) => b.lines.map(({ row }, n) => [row.pc, { block: b, n }])));
  let now = {};
  const mark = () => {
    for (const g of world.querySelectorAll('.line')) {
      g.setAttribute('aria-selected', String(Number(g.dataset.address) === now.address));
    }
  };
  // The step that is open, the way it took from the end of its block, and the picture over it if it is out of sight.
  const stand = ({ address, to }, isForced) => {
    if (address === undefined || (address === now.address && to === now.to)) return;
    const isOther = address !== now.address;
    now = { address, to };
    mark();
    const at = blockAt.get(address);
    for (const [key, g] of nodes) g.setAttribute('aria-selected', String(key === at?.block.key));
    const isLast = at && at.n === at.block.lines.length - 1;
    const next = isLast && blockAt.get(to);
    for (const e of world.querySelectorAll('.edge')) {
      e.toggleAttribute('data-now', !!next && e.dataset.from === at.block.key && e.dataset.to === next.block.key);
    }
    if (!at || !isOther || !picture.clientWidth) return;
    const { x, y } = places.get(at.block.key);
    const line = { x, y: y + at.n * LINE };
    const sight = sightOf();
    const [right, low] = [line.x + Math.min(at.block.width, sight.width), line.y + LINE];
    const isWithin =
      line.x >= view.x && right <= view.x + sight.width && line.y >= view.y && low <= view.y + sight.height;
    if (isWithin && !isForced) return;
    view.x = x + at.block.width / 2 - sight.width / 2;
    view.y = line.y - sight.height / 2;
    place();
  };
  const fit = () => {
    const { clientWidth: width, clientHeight: height } = picture;
    view.zoom = Math.max(0.02, Math.min(1, (width - 24) / size.width, (height - 24) / size.height));
    view.x = (size.width - width / view.zoom) / 2;
    view.y = -12 / view.zoom;
    place();
  };
  return { picture, stand, fit, place };
}

// The picture stays as long as the program and the names in it do, and its place as long as the program does.
let shown = {};
export function hangFlow(app, tracer, holder) {
  if (!holder) return;
  const { data: graph, error } = tracer.graph;
  const rows = tracer.program.data?.rows;
  if (!graph || !rows || tracer.program.data.run !== graph.run) {
    holder.replaceChildren(el('p', { class: error ? 'bad' : 'soft' }, error || 'Lifting the program…'));
    return;
  }
  const nameOf = (opcode) => {
    const name = tracer.meta.interpreter && app.names.of(tracer.handler(opcode));
    return name ? marked(name) : undefined;
  };
  const names = [...new Set(rows.map((r) => r.opcode))].map(nameOf).join('\n');
  const isSame = shown.graph === graph && shown.names === names;
  if (!isSame || holder.firstChild !== shown.picture) {
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = getComputedStyle(holder).font;
    const letter = pen.measureText('0'.repeat(100)).width / 100;
    const isKnown = shown.graph === graph;
    const view = isKnown ? shown.view : { x: -12, y: -12, zoom: 1 };
    if (!isSame) shown = { graph, names, view, ...draw(tracer, { graph, rows, nameOf, letter }, view) };
    holder.replaceChildren(shown.picture);
    if (isKnown) shown.place();
    else shown.fit();
    // The whole of it could not be read: then it begins at the step.
    shown.isFar = !isKnown && view.zoom < 0.6;
    if (shown.isFar) {
      view.zoom = 1;
      shown.place();
    }
  }
  const { address, to } = tracer.moment.data ?? {};
  shown.stand({ address, to }, shown.isFar);
  if (address !== undefined) shown.isFar = false;
}
export const fitFlow = () => shown.fit?.();
