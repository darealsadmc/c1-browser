// The call graph as a picture: one box for each function, lines from callers on the left to what they called. Drag to
// move, wheel to zoom.
import { count, fnOf, spot } from './format.js';
import { layout } from './graph-layout.js';
import { panZoom } from './pan-zoom.js';
import { svg } from './svg.js';

const BOX = { width: 196, height: 36, gapX: 70, gapY: 10 };
const LETTERS = 27; // That fit into a box
const cut = (text) => (text.length > LETTERS ? `${text.slice(0, LETTERS - 1)}…` : text);

function line(edge, places, back) {
  const [a, b] = [places.get(edge.from), places.get(edge.to)];
  const middle = BOX.height / 2;
  const [x1, y1, x2, y2] = [a.x + BOX.width, a.y + middle, b.x, b.y + middle];
  // Back to a caller, or to itself: around the outside.
  const bend = back ? 40 : Math.max(24, (x2 - x1) / 2);
  const thick = Math.min(4, 1 + Math.log10(edge.n));
  const path = svg('path', {
    class: back ? 'way back' : 'way',
    d: `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`,
    'stroke-width': thick.toFixed(1),
    'marker-end': 'url(#arrow)',
  });
  path.append(svg('title', {}, `${count(edge.n)} events, called at ${edge.sites.slice(0, 8).join(', ')}`));
  return path;
}
function box(node, { x, y }) {
  const kind = node.sends ? 'send' : node.own ? 'take' : undefined;
  const g = svg('g', { class: 'box', transform: `translate(${x} ${y})`, 'data-function': node.key, 'data-kind': kind });
  g.append(
    svg('rect', { width: BOX.width, height: BOX.height, rx: 3 }),
    ...(kind ? [svg('rect', { class: 'mark', width: 3, height: BOX.height })] : []),
    svg('text', { x: 10, y: 15 }, cut(fnOf(node.who))),
    svg('text', { x: 10, y: 29, class: 'soft' }, cut(`${spot(node.who)}`)),
    svg('text', { x: BOX.width - 6, y: 15, class: 'soft end' }, count(node.steps)),
    svg(
      'title',
      {},
      `${fnOf(node.who)} ${spot(node.who)}\n${count(node.steps)} events with it on the stack, ${count(node.own)} of its own, ${count(node.sends)} requests`,
    ),
  );
  return g;
}

function draw(app, graph, view) {
  const { places, back, ...size } = layout(graph.nodes, graph.edges, BOX);
  const picture = svg('svg', { class: 'graph', role: 'img', 'aria-label': 'Call graph' });
  const arrow = svg(
    'marker',
    {
      id: 'arrow',
      viewBox: '0 0 6 6',
      refX: 6,
      refY: 3,
      markerWidth: 6,
      markerHeight: 6,
      markerUnits: 'userSpaceOnUse',
      orient: 'auto',
    },
    svg('path', { d: 'M0 0L6 3L0 6z' }),
  );
  const world = svg(
    'g',
    {},
    ...graph.edges.map((e) => line(e, places, back.has(e) || e.from === e.to)),
    ...graph.nodes.map((n) => box(n, places.get(n.key))),
  );
  const chose = (target) => {
    const chosen = target.closest('[data-function]');
    if (chosen) app.function(chosen.dataset.function);
  };
  const place = panZoom(picture, world, view, { chose });
  place();
  picture.append(svg('defs', {}, arrow), world);
  const fit = () => {
    const { width, height } = picture.getBoundingClientRect();
    view.zoom = Math.min(1, (width - 24) / size.width, (height - 24) / size.height);
    view.x = view.y = -12 / view.zoom;
    place();
  };
  return { picture, fit };
}

// The picture stays as long as the graph does, and its place and size as long as it is about the same script.
let shown = {};
export function hangGraph(app, box) {
  const graph = app.traced?.data;
  if (!box || !graph) return;
  if (shown.graph !== graph || box.firstChild !== shown.picture) {
    const { focus } = app.state;
    const view = shown.view && shown.focus === focus ? shown.view : { x: -12, y: -12, zoom: 1 };
    shown = { graph, focus, view, ...draw(app, graph, view) };
    box.replaceChildren(shown.picture);
  }
  for (const g of box.querySelectorAll('.box')) {
    g.setAttribute('aria-selected', String(app.state.chosen === `function ${g.dataset.function}`));
  }
}
export const fitGraph = () => shown.fit?.();
