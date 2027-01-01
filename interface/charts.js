// The charts. Every value in a tooltip is also in a list or table on the page.
import { callsOf } from './counts.js';
import { KINDS, clock, count, el, millis, plural } from './format.js';

const tip = document.getElementById('tip');
export function showTip(at, ...lines) {
  tip.replaceChildren(...lines);
  tip.hidden = false;
  const { width, height } = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(6, Math.min(innerWidth - width - 6, at.clientX + 14))}px`;
  tip.style.top = `${Math.max(6, Math.min(innerHeight - height - 6, at.clientY + 14))}px`;
}
export const hideTip = () => {
  tip.hidden = true;
};

const weigh = { run: (i) => i.ms, take: callsOf, send: () => 1, store: (i) => i.count ?? 1, message: () => 1 };
const sayWeight = { run: millis, take: count, send: count, store: count, message: count };
const UNITS = { take: 'call', send: 'request', store: 'write', message: 'message' };
export const colour = (name) => {
  const probe = el('span');
  probe.style.color = `var(--${name})`;
  document.body.append(probe);
  const out = getComputedStyle(probe).color;
  probe.remove();
  return out;
};
const STEPS = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 1800000, 3600000];
const BARS = [1, 2, 5, 10, 20, 50, ...STEPS]; // How long one bar can be
const inWords = (ms) => (ms < 1000 ? `${ms} ms` : ms < 60000 ? `${ms / 1000} s` : `${ms / 60000} min`);
const since = (ms) =>
  ms < 60000
    ? `${Number((ms / 1000).toPrecision(2))} s`
    : `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}`;

// The moment the views stand at, when somebody chose one.
function playhead(g, { from, to, head }, width, height) {
  if (head === undefined || head === null || head < from || head > to) return;
  g.fillStyle = colour('accent');
  g.fillRect(Math.round(((head - from) / (to - from)) * width) - 1, 0, 2, height);
}

// The whole visit in one low row, on every view. Dragging picks a time, a click goes to a moment.
export class Strip {
  node = el('canvas', { id: 'strip-chart', role: 'img', 'aria-label': 'The whole visit' });
  #data = { items: [], from: 0, to: 1 };
  #drag = null;
  #hover = null;

  constructor(picked, put) {
    const { node } = this;
    const time = (x) =>
      this.#data.from + Math.max(0, Math.min(1, x / node.clientWidth)) * (this.#data.to - this.#data.from);
    node.onpointerdown = (e) => {
      this.#drag = e.offsetX;
      node.setPointerCapture(e.pointerId);
    };
    node.onpointermove = (e) => {
      this.#hover = e.offsetX;
      this.#draw();
      const at = time(e.offsetX);
      showTip(
        e,
        el('b', {}, `${((at - this.#data.from) / 1000).toFixed(3)} s`),
        el('span', { class: 'soft' }, clock(at)),
      );
    };
    node.onpointerleave = () => {
      this.#hover = null;
      this.#draw();
      hideTip();
    };
    node.onpointerup = (e) => {
      const [a, b] = [this.#drag, e.offsetX].sort((x, y) => x - y);
      this.#drag = null;
      if (b - a > 4) picked(time(a), time(b));
      else put(time(b));
    };
    new ResizeObserver(() => this.#draw()).observe(node);
  }

  // `range` is what the views show of it, `head` the moment they stand at.
  set(data) {
    this.#data = data;
    this.#draw();
  }

  #draw() {
    const { node } = this;
    const [width, height] = [node.clientWidth, node.clientHeight];
    if (!width) return;
    const { items, from, to, range, head } = this.#data;
    const kinds = Object.keys(KINDS);
    const n = Math.max(20, Math.floor(width / 3));
    const bins = kinds.map(() => new Float64Array(n));
    for (const i of items) {
      const kind = kinds.indexOf(i.kind);
      if (kind >= 0) bins[kind][Math.min(n - 1, Math.max(0, Math.floor(((i.at - from) / (to - from)) * n)))]++;
    }
    node.width = width * devicePixelRatio;
    node.height = height * devicePixelRatio;
    const g = node.getContext('2d');
    g.scale(devicePixelRatio, devicePixelRatio);
    const total = Array.from({ length: n }, (_, k) => bins.reduce((sum, b) => sum + b[k], 0));
    // Few events have to be seen beside many, so the height is the root of the number.
    const most = Math.sqrt(Math.max(...total, 1));
    kinds.forEach((kind, row) => {
      g.fillStyle = colour(kind);
      for (let k = 0; k < n; k++) {
        if (!bins[row][k]) continue;
        const whole = Math.max(2, (Math.sqrt(total[k]) / most) * (height - 2));
        const below = bins.slice(0, row).reduce((sum, b) => sum + b[k], 0);
        g.fillRect(
          (k * width) / n,
          height - (whole * (below + bins[row][k])) / total[k],
          Math.max(1, width / n - 1),
          (whole * bins[row][k]) / total[k],
        );
      }
    });
    const x = (at) => ((at - from) / (to - from)) * width;
    const shown = head === null || head === undefined ? range : [from, head];
    if (shown) {
      g.fillStyle = colour('card');
      g.globalAlpha = 0.72;
      g.fillRect(0, 0, x(shown[0]), height);
      g.fillRect(x(shown[1]), 0, width, height);
      g.globalAlpha = 1;
    }
    if (this.#hover !== null) {
      g.fillStyle = colour('soft');
      g.fillRect(this.#hover, 0, 1, height);
      if (this.#drag !== null) {
        g.globalAlpha = 0.25;
        g.fillRect(Math.min(this.#drag, this.#hover), 0, Math.abs(this.#hover - this.#drag), height);
        g.globalAlpha = 1;
      }
    }
    playhead(g, this.#data, width, height);
  }
}

const LANE = 30; // Pixels
const AXIS = 18;
// Rows of columns over one clock: what happened when. Dragging picks a time. CPU has a row when it was recorded.
export class Lanes {
  node = el('canvas', { id: 'lanes', tabindex: 0, role: 'img' });
  #data = { items: [], from: 0, to: 1, start: 0 };
  #bins = {};
  #bar = 1; // Milliseconds
  #kinds = Object.keys(KINDS);
  #hover = null;
  #drag = null;
  #picked;

  // `picked` gets a time that was dragged over, `put` one that was clicked.
  constructor(picked, put = () => {}) {
    this.#picked = picked;
    this.node.onpointermove = (e) => {
      this.#hover = e.offsetX;
      this.#draw();
      this.#tell(e);
    };
    this.node.onpointerleave = () => {
      this.#hover = null;
      this.#draw();
      hideTip();
    };
    this.node.onpointerdown = (e) => {
      this.#drag = e.offsetX;
      this.node.setPointerCapture(e.pointerId);
    };
    this.node.onpointerup = (e) => {
      const [a, b] = [this.#drag, e.offsetX].sort((x, y) => x - y);
      this.#drag = null;
      if (b - a > 4) this.#picked(this.#time(a), this.#time(b));
      else put(this.#time(b));
      this.#draw();
    };
    new ResizeObserver(() => this.set(this.#data)).observe(this.node);
  }

  set(data) {
    this.#data = data;
    this.#kinds = Object.keys(KINDS).filter((k) => k !== 'run' || data.isSampled);
    this.node.style.height = `${this.#kinds.length * LANE + AXIS}px`;
    const long = data.to - data.from || 1;
    const least = long / Math.max(20, Math.floor(this.node.clientWidth / 6));
    this.#bar = BARS.find((ms) => ms >= least) ?? BARS.at(-1);
    const n = Math.ceil(long / this.#bar);
    this.#bins = Object.fromEntries(this.#kinds.map((k) => [k, new Float64Array(n)]));
    for (const i of data.items) {
      const at = Math.floor((i.at - data.from) / this.#bar);
      if (at >= 0 && i.kind in this.#bins) this.#bins[i.kind][Math.min(n - 1, at)] += weigh[i.kind](i);
    }
    this.node.setAttribute(
      'aria-label',
      `Activity over time: ${Object.entries(this.#bins)
        .map(([k, b]) => `${KINDS[k]} ${sayWeight[k](b.reduce((x, y) => x + y, 0))}`)
        .join(', ')}`,
    );
    this.#draw();
  }

  #time(x) {
    return this.#data.from + (x / this.node.clientWidth) * (this.#data.to - this.#data.from);
  }

  #tell(e) {
    const bar = Math.floor((this.#time(e.offsetX) - this.#data.from) / this.#bar);
    const at = Math.max(0, Math.min(this.#bins.take.length - 1, bar));
    showTip(
      e,
      el('b', {}, clock(this.#time(e.offsetX))),
      ...this.#kinds.map((k) =>
        el(
          'div',
          { 'data-kind': k },
          el('span', { class: 'key' }),
          el('b', {}, sayWeight[k](this.#bins[k][at])),
          el('span', { class: 'soft' }, KINDS[k]),
        ),
      ),
    );
  }

  #draw() {
    const { node } = this;
    const width = node.clientWidth;
    const height = node.clientHeight;
    if (!width || !this.#bins.take) return;
    node.width = width * devicePixelRatio;
    node.height = height * devicePixelRatio;
    const g = node.getContext('2d');
    g.scale(devicePixelRatio, devicePixelRatio);
    g.font = '11px "Inter Variable", "Segoe UI", sans-serif';
    const soft = colour('soft');
    const rule = colour('rule');
    const bottom = AXIS;
    const lane = (height - bottom) / this.#kinds.length;
    this.#kinds.forEach((kind, row) => {
      const bins = this.#bins[kind];
      const top = row * lane;
      const base = Math.round(top + lane) - 0.5;
      const most = Math.max(...bins);
      g.strokeStyle = rule;
      g.beginPath();
      g.moveTo(0, base);
      g.lineTo(width, base);
      g.stroke();
      g.fillStyle = colour(kind);
      const step = (width * this.#bar) / (this.#data.to - this.#data.from || 1);
      bins.forEach((v, i) => {
        if (!v) return;
        const h = Math.max(2, (v / most) * (lane - 18));
        g.beginPath();
        g.roundRect(i * step, base - h, Math.max(1, step - 2), h, [2, 2, 0, 0]);
        g.fill();
      });
      g.fillStyle = soft;
      g.textAlign = 'left';
      g.fillText(KINDS[kind], 0, top + 12);
      if (most) {
        g.textAlign = 'right';
        const peak = kind in UNITS ? plural(most, UNITS[kind]) : millis(most);
        g.fillText(`peak ${peak} per ${inWords(this.#bar)}`, width, top + 12);
      }
    });
    this.#axis(g, width, height, soft);
    playhead(g, this.#data, width, height - bottom);
    if (this.#hover !== null) {
      if (this.#drag !== null) {
        g.fillStyle = colour('accent');
        g.globalAlpha = 0.15;
        g.fillRect(Math.min(this.#drag, this.#hover), 0, Math.abs(this.#hover - this.#drag), height - bottom);
        g.globalAlpha = 1;
      }
      g.fillStyle = soft;
      g.fillRect(this.#hover, 0, 1, height - bottom);
    }
  }

  #axis(g, width, height, soft) {
    const { from, to, start } = this.#data;
    const step = STEPS.find((s) => (to - from) / s <= width / 70) ?? STEPS.at(-1);
    g.fillStyle = soft;
    for (let t = Math.ceil((from - start) / step) * step; t <= to - start; t += step) {
      const x = ((t + start - from) / (to - from)) * width;
      g.textAlign = x < 16 ? 'left' : x > width - 16 ? 'right' : 'center';
      g.fillText(since(t), x, height - 3);
    }
  }
}
