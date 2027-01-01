// The charts. Every value in a tooltip is also in a list or table on the page.
import { count, el, plural } from './format.js';
import { lengthSaid, roundUp, scaleFor, ticksFor, timeSaid } from './time-columns.js';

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

// The colours of the page as the canvas needs them, worked out once for each theme.
const colours = new Map();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => colours.clear());
export const colour = (name) => {
  if (!colours.has(name)) {
    const probe = el('span');
    probe.style.color = `var(--${name})`;
    document.body.append(probe);
    colours.set(name, getComputedStyle(probe).color);
    probe.remove();
  }
  return colours.get(name);
};

const [AXIS, WIDEST] = [16, 24]; // Pixels: the line with the times, and a column
// What happened when, as stacked columns that stand for round lengths of time. Dragging picks a stretch. A press or
// Enter picks a column, or with `put` goes to a moment. The arrows lead from column to column.
export class TimeColumns {
  #data;
  #scale;
  #width = 0;
  #at = null; // The column under the pointer or the one the keys are at
  #anchor = null;
  #isWaiting = false;
  #picked;

  constructor(id, picked) {
    this.#picked = picked;
    this.node = el('canvas', { id, tabindex: 0, role: 'slider', 'aria-valuemin': 1 });
    const { node } = this;
    const moved = (e) => {
      this.#stand(this.#columnAt(e.offsetX));
      this.#tell(e, e.offsetX);
    };
    node.onpointermove = moved;
    node.onpointerleave = () => this.#leave();
    node.onblur = () => this.#leave();
    node.onpointerdown = (e) => {
      this.#anchor = this.#columnAt(e.offsetX);
      this.#pressed = e.offsetX;
      node.setPointerCapture(e.pointerId);
    };
    node.onpointerup = (e) => {
      const from = this.#pressed;
      this.#pressed = null;
      if (!this.#data || from === null) return;
      if (Math.abs(e.offsetX - from) > 4) this.#pick(this.#anchor, this.#columnAt(e.offsetX));
      else if (this.#data.put) this.#data.put(this.#time(e.offsetX));
      else this.#pick(this.#anchor, this.#anchor);
      this.#anchor = null;
      this.#draw();
    };
    node.onkeydown = (e) => this.#key(e);
    // Measured at once: a press in the same picture goes by it. Only the painting waits.
    new ResizeObserver(() => {
      this.#width = node.clientWidth;
      if (this.#data) this.set(this.#data);
    }).observe(node);
  }
  #pressed = null;

  /**
   * { items, name, counts, series: [{ title, colour }], from, to, range, head, what, isOpen, isRoot, put }. `name`
   * says which items these are, and `isOpen` that they can still change. `counts` is a Counts for these series, `range`
   * what the views show of them and `head` the moment they stand at. `what`: one of what is counted. `isRoot`: few have
   * to be seen beside very many, so the height is the root of the number.
   */
  set(data) {
    this.#data = data;
    if (!this.#width) return;
    this.#scale = scaleFor({ from: data.from, to: data.to, width: this.#width }, this.#scale);
    data.counts.of(data.items, this.#scale, data.isOpen ? undefined : data.name);
    this.#label();
    this.#draw();
  }
  /** How the columns lie now, for what is drawn beside them. */
  get scale() {
    return this.#scale;
  }

  #columnAt(x) {
    return Math.max(0, Math.min(this.#scale.count - 1, Math.floor((x / this.#width) * this.#scale.count)));
  }
  #time(x) {
    const { from, count: n, length } = this.#scale;
    return from + Math.max(0, Math.min(1, x / this.#width)) * n * length;
  }
  #pick(a, b) {
    const { from, length } = this.#scale;
    const [first, last] = [a, b].sort((x, y) => x - y);
    // Up to just before the edge: what is on it belongs to the next column.
    this.#picked(from + first * length, from + (last + 1) * length - 0.0001);
  }
  #stand(at) {
    if (at === this.#at) return;
    this.#at = at;
    this.#draw();
  }
  #leave() {
    [this.#at, this.#pressed, this.#anchor] = [null, null, null];
    this.#draw();
    hideTip();
  }
  #key(e) {
    if (!this.#scale) return;
    const last = this.#scale.count - 1;
    const now = this.#at ?? -1;
    const to = { ArrowLeft: Math.max(0, now - 1), ArrowRight: Math.min(last, now + 1), Home: 0, End: last }[e.key];
    if (to !== undefined) {
      this.#anchor = e.shiftKey ? (this.#anchor ?? Math.max(0, now)) : null;
      this.#stand(to);
      this.#label();
      const { left, top, height } = this.node.getBoundingClientRect();
      const x = ((to + 0.5) * this.#width) / this.#scale.count;
      this.#tell({ clientX: left + x, clientY: top + height / 2 }, x);
    } else if ((e.key === 'Enter' || e.key === ' ') && this.#at !== null) {
      if (this.#data.put && this.#anchor === null)
        this.#data.put(this.#scale.from + (this.#at + 1) * this.#scale.length - 0.0001);
      else this.#pick(this.#anchor ?? this.#at, this.#at);
      this.#anchor = null;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // What is in a column: [series, number], without the empty ones.
  #parts(at) {
    const { series, counts } = this.#data;
    return series.map((s, k) => [s, counts.parts[at * series.length + k]]).filter(([, n]) => n);
  }
  #span(a, b = a) {
    const { length } = this.#scale;
    return `${timeSaid(a * length, length)} – ${timeSaid((b + 1) * length, length)}`;
  }
  #tell(e, x) {
    const { put, what, counts } = this.#data;
    const at = this.#at;
    const [a, b] = [this.#anchor ?? at, at].sort((m, n) => m - n);
    const { length } = this.#scale;
    showTip(
      e,
      el('b', {}, put ? `${((this.#time(x) - this.#scale.from) / 1000).toFixed(3)} s` : this.#span(a, b)),
      el('div', {}, el('b', {}, plural(counts.totals[at], what)), ` per ${lengthSaid(length)}`),
      ...this.#parts(at).map(([s, n]) => {
        const key = el('span', { class: 'key' });
        key.style.background = `var(--${s.colour})`;
        return el('div', {}, key, el('b', {}, count(n)), el('span', { class: 'soft' }, s.title));
      }),
    );
  }
  // What a screen reader says of the chart, and of the column the keys are at.
  #label() {
    const { series, counts, what } = this.#data;
    const said = (numbers) =>
      numbers.flatMap((n, k) => (n ? `${series[k].title} ${count(n)}` : [])).join(', ') || 'none';
    const sums = series.map(() => 0);
    counts.parts.forEach((n, k) => (sums[k % series.length] += n));
    const at = this.#at ?? 0;
    const about = {
      'aria-label': `${what}s over time, a column is ${lengthSaid(this.#scale.length)}: ${said(sums)}`,
      'aria-valuemax': this.#scale.count,
      'aria-valuenow': at + 1,
      'aria-valuetext': `${this.#span(at)}: ${said([...counts.parts.slice(at * sums.length, (at + 1) * sums.length)])}`,
    };
    for (const [name, value] of Object.entries(about)) this.node.setAttribute(name, value);
  }

  // Once in a frame, however often something changes.
  #draw() {
    if (this.#isWaiting) return;
    this.#isWaiting = true;
    requestAnimationFrame(() => {
      this.#isWaiting = false;
      if (this.#data && this.#width && this.#scale) this.#paint();
    });
  }
  #paint() {
    const { node } = this;
    const [width, height] = [this.#width, node.clientHeight];
    const [wide, high] = [width, height].map((n) => Math.round(n * devicePixelRatio));
    if (node.width !== wide || node.height !== high) [node.width, node.height] = [wide, high];
    const g = node.getContext('2d');
    g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    g.clearRect(0, 0, width, height);
    const { series, counts, range, head, isRoot } = this.#data;
    const { from, length, count: n } = this.#scale;
    const base = height - AXIS;
    const step = width / n;
    const size = isRoot ? Math.sqrt : (v) => v;
    const top = roundUp(counts.totals.reduce((a, b) => Math.max(a, b), 0));
    const isTall = base > 80;
    const room = base - (isTall ? 14 : 2);
    g.font = '11px "Inter Variable", "Segoe UI", sans-serif';
    if (this.#at !== null) {
      const [a, b] = [this.#anchor ?? this.#at, this.#at].sort((x, y) => x - y);
      g.fillStyle = colour('hover');
      g.fillRect(a * step, 0, (b - a + 1) * step, base);
    }
    g.fillStyle = colour('rule');
    g.fillRect(0, base, width, 1);
    const lines = !isTall ? [] : top % 2 ? [1] : [0.5, 1]; // Parts of the height that have a whole number
    for (const share of lines) g.fillRect(0, Math.round(base - room * share), width, 1);

    const gap = step >= 6 ? 2 : step >= 3 ? 1 : 0;
    const thick = Math.min(WIDEST, step - gap);
    const until = head ?? range?.[1] ?? Infinity;
    for (let k = 0; k < n; k++) {
      const total = counts.totals[k];
      if (!total) continue;
      const start = from + k * length;
      g.globalAlpha = start + length <= (range?.[0] ?? -Infinity) || start > until ? 0.3 : 1;
      const all = Math.max(2, (size(total) / size(top)) * room);
      const x = k * step + (step - gap - thick) / 2;
      let below = 0;
      series.forEach((s, at) => {
        const part = counts.parts[k * series.length + at];
        if (!part) return;
        const [low, up] = [base - (below / total) * all, base - ((below + part) / total) * all];
        below += part;
        const isLast = below >= total;
        // The gap is taken from a part that has the room for it.
        const space = low < base && low - up > 3 ? 2 : 0;
        const round = isLast && thick >= 5 ? Math.min(3, low - up) : 0;
        g.fillStyle = colour(s.colour);
        g.beginPath();
        g.roundRect(x, up, thick, Math.max(1, low - up - space), [round, round, 0, 0]);
        g.fill();
      });
    }
    g.globalAlpha = 1;
    g.fillStyle = colour('soft');
    if (isTall) {
      g.textAlign = 'right';
      for (const share of lines) g.fillText(count(top * share), width, Math.round(base - room * share) - 3);
    }
    const every = ticksFor(n * length, width);
    for (let t = 0; t <= n * length; t += every) {
      const x = (t / (n * length)) * width;
      g.textAlign = x < 20 ? 'left' : x > width - 20 ? 'right' : 'center';
      g.fillText(timeSaid(t, every), x, height - 3);
    }
    if (head !== undefined && head !== null && head >= from && head <= from + n * length) {
      g.fillStyle = colour('accent');
      g.fillRect(Math.round(((head - from) / length) * step) - 1, 0, 2, base);
    }
  }
}
