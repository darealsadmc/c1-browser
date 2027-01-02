// The loudness of a voice as it comes: thin bars that walk from right to left, the newest at the right edge.
const BAR = 3;
const STEP = 5; // A bar and the space beside it
const LEAST = 3; // Pixels of silence, which is a row of dots
const isCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Wave {
  node = Object.assign(document.createElement('canvas'), { className: 'wave' });
  #bars = []; // 0 to 1
  #every = 50; // Milliseconds from one to the next
  #last = 0; // When the newest came
  #runs = 0;

  constructor() {
    this.node.setAttribute('aria-hidden', 'true');
  }
  add(level) {
    const now = performance.now();
    this.#bars.push(level);
    if (this.#bars.length > 1000) this.#bars.splice(0, 500);
    // Two can come in one answer of the browser. They walk on as if each had come in its time.
    this.#last = Math.max(now - this.#every, Math.min(this.#last + this.#every, now));
    this.#run();
  }
  /** Stands still, and keeps what it shows. */
  rest() {
    cancelAnimationFrame(this.#runs);
    this.#runs = 0;
    this.#draw(1);
  }
  clear() {
    this.#bars = [];
    this.rest();
  }
  #run() {
    if (this.#runs) return;
    const next = () => {
      if (!this.node.isConnected) {
        this.#runs = 0;
        return;
      }
      this.#draw(isCalm() ? 1 : Math.min(1, (performance.now() - this.#last) / this.#every));
      this.#runs = requestAnimationFrame(next);
    };
    this.#runs = requestAnimationFrame(next);
  }
  // `part`: how much of its way the newest bar has gone
  #draw(part) {
    const { node } = this;
    const { clientWidth: wide, clientHeight: high } = node;
    if (!wide) return;
    const scale = devicePixelRatio;
    const [width, height] = [Math.round(wide * scale), Math.round(high * scale)];
    if (node.width !== width || node.height !== height) Object.assign(node, { width, height });
    const pen = node.getContext('2d');
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.clearRect(0, 0, wide, high);
    pen.fillStyle = getComputedStyle(node).color;
    pen.beginPath();
    for (let n = 0; n * STEP < wide + STEP; n++) {
      const level = this.#bars.at(-1 - n) ?? 0;
      const x = wide - BAR + (1 - part) * STEP - n * STEP;
      const size = Math.max(LEAST, level * high);
      pen.roundRect(x, (high - size) / 2, BAR, size, BAR / 2);
    }
    pen.fill();
  }
}
