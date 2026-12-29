// The SHA-256 of the text of each script. Names and marks belong to the text, and not to its number in a recording.
export class Digests {
  #ask;
  #known = new Map(); // number of a script -> digest
  #upTo = 0; // Scripts that were asked for
  #looked = -1; // How many events there were then
  constructor(ask) {
    this.#ask = ask;
  }
  forget() {
    this.#known.clear();
    this.#upTo = 0;
    this.#looked = -1;
  }
  /** The digest, if it is known already. */
  get(id) {
    return this.#known.get(id);
  }
  async of(id) {
    if (!this.#known.has(id)) this.#known.set(id, (await this.#ask({ ask: 'script', id })).sha256);
    return this.#known.get(id);
  }
  /** Those of all scripts, which takes a moment. Says whether there are new ones. */
  async wantAll(count) {
    if (this.#looked === count) return false;
    this.#looked = count;
    const { digests = [], count: upTo = this.#upTo } = await this.#ask({ ask: 'digests', from: this.#upTo });
    this.#upTo = upTo;
    for (const [id, digest] of digests) this.#known.set(id, digest);
    return digests.length > 0;
  }
  all() {
    return [...this.#known];
  }
}
