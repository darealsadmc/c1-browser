// In which order the answers of the network had come to a recorded page. A replay has all of them at once, so each one
// is given when those that were there before it have come. The engine holds back code in the same way, see "Order" in
// docs/REPLAY.md, but which of two promises is kept first is decided by the answers alone.
const PATIENCE = 1000; // Without any progress. The answer in front was asked for then, and is not now
const WHILE_LOADING = 5000; // While an answer is on its way. A large one takes long to be handed over
const MOST_PASSED = 5; // So often in a row; then this is another run, and waiting would only make it slow

export class AnswerOrder {
  #answers = new Map(); // Number of the request -> { asked, began, ended }, for those that have not come, by `ended`
  #open = new Map(); // The browser's name of a request -> its number, from when it is answered until all of it is there
  #held = [];
  #isFree;
  #timer;
  #moved = performance.now();
  #passed = 0;
  /** How many answers did not come before others as they had, because nobody asked for them in time. */
  missed = 0;

  /**
   * `rows` are requests of a session with their moments, see network.js. `isFree()` ends when the page has time: one
   * that calculates can still ask for what is missing.
   */
  constructor(rows, isFree = async () => {}) {
    const answers = rows.map(({ id, moments }) => [id, JSON.parse(moments ?? 'null')]).filter(([, m]) => m);
    for (const [id, [asked, began, ended]] of answers.sort(([, a], [, b]) => a[2] - b[2]))
      this.#answers.set(id, { asked, began, ended });
    this.#isFree = isFree;
  }
  /** Ends when request `id` may be answered. False when the replay is over. `name` is what the browser calls it. */
  async turn(id, name) {
    this.arrived(name); // A redirect goes on under the same name.
    const answer = this.#answers.get(id);
    if (!answer) return true;
    this.#moved = performance.now();
    const mayGo = await new Promise((go) => {
      this.#held.push({ id, answer, name, go });
      this.#look();
    });
    return mayGo;
  }
  /** All of an answer is there, or the page wants it no more. */
  arrived(name) {
    const dropped = this.#held.find((h) => name !== undefined && h.name === name);
    if (!dropped && !this.#open.has(name)) return;
    this.#answers.delete(dropped?.id ?? this.#open.get(name));
    this.#open.delete(name);
    this.#held = this.#held.filter((h) => h !== dropped);
    dropped?.go(false);
    this.#moved = performance.now();
    this.#look();
  }
  end() {
    clearTimeout(this.#timer);
    this.#answers.clear();
    for (const { go } of this.#held.splice(0)) go(false);
  }

  // What was asked for after the first bytes of an answer can have been asked for because of them, as the scripts of a
  // page that is still coming in. Nobody waits for that.
  #before({ began, ended }) {
    const out = [];
    for (const [id, other] of this.#answers) {
      if (other.ended >= ended) break;
      if (other.asked < began) out.push(id);
    }
    return out;
  }
  #look() {
    const isReady = ({ answer }) => !this.#before(answer).length;
    const ready = this.#held.filter(isReady);
    this.#held = this.#held.filter((h) => !ready.includes(h));
    for (const { id, name, go } of ready) {
      // Without a name nobody can say when it is there.
      if (name === undefined) this.#answers.delete(id);
      else this.#open.set(name, id);
      go(true);
    }
    if (ready.length) this.#passed = 0;
    if (ready.some(({ name }) => name === undefined)) this.#look();
    else this.#wait();
  }
  #wait() {
    clearTimeout(this.#timer);
    if (!this.#held.length) return;
    const left = this.#moved + (this.#open.size ? WHILE_LOADING : PATIENCE) - performance.now();
    this.#timer = setTimeout(() => this.#passOver(), Math.max(0, left));
  }
  // What came next in the recording does not come: go on with the first of those that are here.
  async #passOver() {
    const moved = this.#moved;
    await this.#isFree();
    if (moved !== this.#moved || !this.#held.length) return;
    const passed = this.#passed + 1;
    const first = this.#held.reduce((a, b) => (b.answer.ended < a.answer.ended ? b : a));
    const lost = passed > MOST_PASSED ? [...this.#answers.keys()] : this.#before(first.answer);
    for (const id of lost) {
      if (this.#held.some((h) => h.id === id)) continue;
      this.#answers.delete(id);
      this.missed++;
    }
    this.#moved = performance.now();
    this.#look();
    this.#passed = passed;
  }
}
