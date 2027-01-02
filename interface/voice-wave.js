// The loudness of a voice as it comes: thin bars that walk from right to left. What is new is sharp, what is older
// fades, and a ring beside it grows with the voice. While words are written down, a light runs to the left, to them.
const BAR = 3;
const STEP = 5; // A bar and the space beside it
const LEAST = 3; // Pixels of silence, which is a row of dots
const OLDEST = 0.35; // How much is left of the colour at the left edge
const PASS = 1100; // Milliseconds of the light from one edge to the other
const isCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Follows a value as a weight on a spring does, without going past it. It can be given another aim at any moment. */
export class Spring {
  at = 0;
  #speed = 0;
  #pull;
  constructor(pull = 260) {
    this.#pull = pull;
  }
  /** One step of `seconds` towards `aim` */
  go(aim, seconds) {
    // After a pause of the page it would fly away.
    for (let left = Math.min(seconds, 0.1); left > 0; left -= 0.008) {
      const step = Math.min(left, 0.008);
      this.#speed += (this.#pull * (aim - this.at) - 2 * Math.sqrt(this.#pull) * this.#speed) * step;
      this.at += this.#speed * step;
    }
    return this.at;
  }
}

export class Wave {
  node = Object.assign(document.createElement('canvas'), { className: 'wave' });
  #bars = []; // 0 to 1
  #every = 50; // Milliseconds from one to the next
  #last = 0; // When the newest came
  #runs = 0;
  #drawn = 0; // When it was drawn last
  #loud = new Spring();
  #sent = 0; // Since when the light runs
  ring = Object.assign(document.createElement('span'), { className: 'ring' });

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
  /** What was heard is being written down. */
  send() {
    this.#sent = performance.now();
    if (isCalm()) this.#rest();
    else this.#run();
  }
  clear() {
    this.#bars = [];
    this.#sent = 0;
    this.#loud = new Spring();
    this.#rest();
  }
  #rest() {
    cancelAnimationFrame(this.#runs);
    this.#runs = 0;
    this.#draw(performance.now(), true);
  }
  #run() {
    if (this.#runs) return;
    const next = () => {
      this.#runs = this.node.isConnected ? requestAnimationFrame(next) : 0;
      if (this.#runs) this.#draw(performance.now(), isCalm());
    };
    this.#runs = requestAnimationFrame(next);
  }
  #draw(now, isStill) {
    const { node } = this;
    const { clientWidth: wide, clientHeight: high } = node;
    if (!wide) return;
    const scale = devicePixelRatio;
    const [width, height] = [Math.round(wide * scale), Math.round(high * scale)];
    if (node.width !== width || node.height !== height) Object.assign(node, { width, height });
    const pen = node.getContext('2d');
    const colour = getComputedStyle(node).color;
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    pen.clearRect(0, 0, wide, high);

    const loud = this.#loud.go(this.#sent ? 0 : (this.#bars.at(-1) ?? 0), (now - this.#drawn) / 1000);
    this.#drawn = now;
    this.ring.style.scale = isStill ? 1 : 1 + 0.9 * Math.max(0, loud);

    // How much of its way the newest bar has gone
    const part = isStill || this.#sent ? 1 : Math.min(1, (now - this.#last) / this.#every);
    const light = this.#sent && !isStill ? wide * (1.3 - (1.6 * ((now - this.#sent) % PASS)) / PASS) : null;
    pen.fillStyle = colour;
    for (let n = 0; n * STEP < wide + STEP; n++) {
      const level = this.#bars.at(-1 - n) ?? 0;
      const x = wide - BAR + (1 - part) * STEP - n * STEP;
      const size = Math.max(LEAST, level * high);
      pen.globalAlpha = light === null ? OLDEST + (1 - OLDEST) * Math.max(0, x / wide) ** 2 : behind(x - light, wide);
      pen.beginPath();
      pen.roundRect(x, (high - size) / 2, BAR, size, BAR / 2);
      pen.fill();
    }
    pen.globalAlpha = 1;
  }
}
// The light has a sharp edge in front, on the left, and fades behind it.
const behind = (far, wide) => (far < 0 ? 0.25 : Math.max(0.25, 1 - (2.2 * far) / wide));
