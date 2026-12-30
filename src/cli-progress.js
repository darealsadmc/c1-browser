// How far a long command is, on stderr, so that what it answers stays clean, and the way to end it. The first Ctrl+C
// ends what reads the trace, and what was found until then is answered. The second one ends the program.
const PATIENT = 2000; // Milliseconds before anything is said
const EVERY = 10_000; // Between two lines where no line can be written over
const MEGABYTE = 1 << 20;
const inMegabytes = (bytes) => Math.round(bytes / MEGABYTE);

export class Progress {
  /** Counts how often somebody asked for an end. The thread that works reads it. */
  stops = new Int32Array(new SharedArrayBuffer(4));
  #output;
  #began = performance.now();
  #last = 0;
  #isOpen = false; // A line that is written over next time
  #stop = () => {
    if (Atomics.add(this.stops, 0, 1)) process.exit(130);
    this.#line('Stopping. What was found until now is answered. Ctrl+C once more ends it at once.', true);
  };
  constructor(output = process.stderr) {
    this.#output = output;
    process.on('SIGINT', this.#stop);
  }
  show({ stage, at, used, left }) {
    const time = performance.now() - this.#began;
    const { isTTY } = this.#output;
    if (time < PATIENT || (!isTTY && time - this.#last < EVERY)) return;
    this.#last = time;
    const all = `${inMegabytes(used)} MB used, ${inMegabytes(left)} MB free`;
    this.#line(`${Math.round(time / 1000)} s  ${[stage, at].filter(Boolean).join(': ')}, ${all}`, !isTTY);
  }
  #line(text, isLast) {
    const over = this.#isOpen ? '\r\x1b[K' : '';
    this.#isOpen = !isLast;
    this.#output.write(`${over}${text}${isLast ? '\n' : ''}`);
  }
  end() {
    if (this.#isOpen) this.#output.write('\r\x1b[K');
    this.#isOpen = false;
    process.off('SIGINT', this.#stop);
  }
}
