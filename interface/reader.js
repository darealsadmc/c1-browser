// Follows the recording while the browser writes it.
import { request } from './platform.js';
import { Session } from './session.js';

export class Reader {
  read = 0;
  behind = 0;
  #number = 0; // Of the part being read. Old parts disappear, so places in the list say nothing.
  #offset = 0;
  #question;
  #ask;
  // `question` is what the browser is asked. With "state?background" it knows that nobody is looking.
  // `ask` answers instead of the browser when a file is read.
  constructor({ light = false, question = 'state', ask = request } = {}) {
    this.session = new Session({ light });
    this.#question = question;
    this.#ask = ask;
  }

  // One look: the state of the browser, what is new, and whether there is more to read at once.
  async step() {
    const state = await this.#ask(this.#question);
    const now = state.parts.find((p) => p.number >= this.#number);
    if (now && now.number !== this.#number) this.#turnTo(now.number);
    let items = [];
    if (now && now.size > this.#offset) {
      const bytes = new Uint8Array(await this.#ask(`data/${now.number}/${this.#offset}`, 'arraybuffer'));
      this.#offset += bytes.length;
      this.read += bytes.length;
      items = this.session.feed(bytes);
    } else if (state.parts.some((p) => p.number > this.#number)) {
      this.#turnTo(this.#number + 1);
      return { state, items, more: true };
    }
    this.behind = state.parts.filter((p) => p.number >= this.#number).reduce((n, p) => n + p.size, 0) - this.#offset;
    return { state, items, more: this.behind > 0 };
  }
  #turnTo(number) {
    if (this.#number) this.session.nextPart();
    this.#number = number;
    this.#offset = 0;
  }

  // Goes on for ever. `tell` gets each step; `trouble` the message when one failed. Looks again after `soon`
  // milliseconds while something is written, and ever more seldom, down to `every`, while nothing is.
  async follow(tell, trouble, every = 400, soon = every) {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    let pause = every;
    for (;;) {
      let more = false;
      try {
        const before = this.read;
        const step = await this.step();
        more = step.more;
        pause = this.read > before ? soon : Math.min(every, pause * 2);
        await tell(step);
      } catch (e) {
        trouble(e.message);
        await wait(2000);
      }
      if (!more) await wait(pause);
    }
  }
}
