// The last answer to a slow question. It is asked again when the question changes, and when more was recorded, but then
// only now and then. Until the new answer is there the old one stays.
export class Latest {
  #ask;
  #later;
  #every;
  #known = null; // { text, count, at }
  #asking = '';
  data = null;
  error = '';
  since = 0; // When the question that is open was asked

  // later(ms) draws the page again after a while
  constructor(ask, later, every = 1500) {
    this.#ask = ask;
    this.#later = later;
    this.#every = every;
  }
  get isAsking() {
    return !!this.#asking;
  }
  forget() {
    this.#known = null;
    this.#asking = '';
    this.data = null;
    this.error = '';
  }
  // Somebody does not want to wait. The same question is asked again only after another one.
  stop() {
    if (!this.#asking) return;
    this.#known = { text: this.#asking, isStopped: true };
    this.#asking = '';
    this.data = null;
    this.error = 'Stopped';
    this.#later(0);
  }
  async want(question, count) {
    const text = JSON.stringify(question);
    if (this.#asking === text) return;
    if (this.#known?.text === text) {
      if (this.#known.isStopped || this.#known.count === count) return;
      const early = this.#known.at + this.#every - Date.now();
      if (early > 0) {
        this.#later(early);
        return;
      }
    }
    this.#asking = text;
    this.since = Date.now();
    const data = await this.#ask(question);
    if (this.#asking !== text) return; // Something else was asked meanwhile
    this.#asking = '';
    this.#known = { text, count, at: Date.now() };
    this.error = data.error ?? '';
    this.data = data.error ? null : data;
    this.#later(0);
  }
}
