// The charts. Every value in a tooltip is also in a list or table on the page.
import { KINDS, bytes, clock, count, el, millis } from './format.js';

const tip = document.getElementById('tip');
export function showTip(at, ...lines) {
  tip.replaceChildren(...lines);
  tip.hidden = false;
  const { width, height } = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(6, Math.min(innerWidth - width - 6, at.clientX + 14))}px`;
  tip.style.top = `${Math.max(6, Math.min(innerHeight - height - 6, at.clientY + 14))}px`;
}
export const hideTip = () => { tip.hidden = true; };

const weigh = { run: i => i.ms, take: i => i.count ?? 1, send: () => 1, store: i => i.count ?? 1, message: () => 1 };
const sayWeight = { run: millis, take: count, send: count, store: count, message: count };
const colour = name => {
  const probe = el('span');
  probe.style.color = `var(--${name})`;
  document.body.append(probe);
  const out = getComputedStyle(probe).color;
  probe.remove();
  return out;
};
const STEPS = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 1800000, 3600000];
const since = ms => (ms < 60000 ? `${ms / 1000} s` : `${Math.floor(ms / 60000)}:${String(Math.round(ms % 60000 / 1000)).padStart(2, '0')}`);

// Five rows of columns over one clock: what happened when. Dragging picks a time.
export class Lanes {
  node = el('canvas', { id: 'lanes', tabindex: 0, role: 'img' });
  #data = { items: [], from: 0, to: 1, start: 0 };
  #bins = {};
  #hover = null;
  #drag = null;
  #picked;

  constructor(picked) {
    this.#picked = picked;
    this.node.onpointermove = e => {
      this.#hover = e.offsetX;
      this.#draw();
      this.#tell(e);
    };
    this.node.onpointerleave = () => {
      this.#hover = null;
      this.#draw();
      hideTip();
    };
    this.node.onpointerdown = e => {
      this.#drag = e.offsetX;
      this.node.setPointerCapture(e.pointerId);
    };
    this.node.onpointerup = e => {
      const [a, b] = [this.#drag, e.offsetX].sort((x, y) => x - y);
      this.#drag = null;
      if (b - a > 4) this.#picked(this.#time(a), this.#time(b));
      this.#draw();
    };
    new ResizeObserver(() => this.set(this.#data)).observe(this.node);
  }

  set(data) {
    this.#data = data;
    const n = Math.max(20, Math.floor(this.node.clientWidth / 6));
    const long = data.to - data.from || 1;
    this.#bins = Object.fromEntries(Object.keys(KINDS).map(k => [k, new Float64Array(n)]));
    for (const i of data.items) {
      const at = Math.floor((i.at - data.from) / long * n);
      if (at >= 0 && i.kind in KINDS) this.#bins[i.kind][Math.min(n - 1, at)] += weigh[i.kind](i);
    }
    this.node.setAttribute('aria-label', `Activity over time: ${Object.entries(this.#bins).map(([k, b]) => `${KINDS[k]} ${sayWeight[k](b.reduce((x, y) => x + y, 0))}`).join(', ')}`);
    this.#draw();
  }

  #time(x) { return this.#data.from + x / this.node.clientWidth * (this.#data.to - this.#data.from); }

  #tell(e) {
    const n = this.#bins.run.length;
    const at = Math.max(0, Math.min(n - 1, Math.floor(e.offsetX / this.node.clientWidth * n)));
    showTip(e, el('b', {}, clock(this.#time(e.offsetX))), ...Object.keys(KINDS).map(k =>
      el('div', { 'data-kind': k }, el('span', { class: 'key' }), el('b', {}, sayWeight[k](this.#bins[k][at])), el('span', { class: 'soft' }, KINDS[k]))));
  }

  #draw() {
    const { node } = this;
    const width = node.clientWidth;
    const height = node.clientHeight;
    if (!width || !this.#bins.run) return;
    node.width = width * devicePixelRatio;
    node.height = height * devicePixelRatio;
    const g = node.getContext('2d');
    g.scale(devicePixelRatio, devicePixelRatio);
    g.font = '11px "Inter Variable", "Segoe UI", sans-serif';
    const soft = colour('soft');
    const rule = colour('rule');
    const bottom = 18;
    const lane = (height - bottom) / 5;
    Object.keys(KINDS).forEach((kind, row) => {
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
      const step = width / bins.length;
      bins.forEach((v, i) => {
        if (!v) return;
        const h = Math.max(2, v / most * (lane - 18));
        g.beginPath();
        g.roundRect(i * step, base - h, Math.max(1, step - 2), h, [2, 2, 0, 0]);
        g.fill();
      });
      g.fillStyle = soft;
      g.textAlign = 'left';
      g.fillText(KINDS[kind], 0, top + 12);
      if (most) {
        g.textAlign = 'right';
        g.fillText(`most ${sayWeight[kind](most)}`, width, top + 12);
      }
    });
    this.#axis(g, width, height, soft);
    if (this.#hover !== null) {
      if (this.#drag !== null) {
        g.fillStyle = colour('brand');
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
    const step = STEPS.find(s => (to - from) / s <= width / 70) ?? STEPS.at(-1);
    g.fillStyle = soft;
    for (let t = Math.ceil((from - start) / step) * step; t <= to - start; t += step) {
      const x = (t + start - from) / (to - from) * width;
      g.textAlign = x < 16 ? 'left' : x > width - 16 ? 'right' : 'center';
      g.fillText(since(t), x, height - 3);
    }
  }
}

// Magnitudes with names: a list that is also a bar chart. Rows: { key, name, value, said, under }.
export function bars(kind, rows, { most = 6, picked, pick }) {
  const longest = Math.max(...rows.map(r => r.value), 0);
  const list = el('ul', { class: 'bars', 'data-kind': kind }, ...rows.slice(0, most).map(r => el('li', {}, el('button', {
    type: 'button', 'aria-pressed': String(picked === r.key), onclick: () => pick(r.key), title: r.title,
  }, el('span', { class: 'cut' }, r.name), el('span', { class: 'value' }, r.said), el('span', { class: 'track' }, r.value > 0 && el('span', { class: 'fill', width: `${r.value / longest * 100}%` })),
  r.under && el('span', { class: 'under cut' }, r.under)))));
  return list;
}
export { bytes };
