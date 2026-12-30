// The last answer that came too late for whoever asked. An agent is told after some seconds that a long question goes
// on, and gets the answer when it asks the same again. Only what a verb gave is kept: what an agent may see of it is
// decided when it is told.
export class KeptAnswer {
  #key;
  #give;
  #isLate;
  constructor(isLate) {
    this.#isLate = isLate;
  }
  async of(question, work) {
    const key = JSON.stringify(question);
    if (this.#give && this.#key === key) {
      const give = this.#give;
      this.#give = undefined; // Asked once more, it is another question: a page can have gone on
      return give();
    }
    try {
      const answer = await work();
      this.#keep(key, () => answer);
      return answer;
    } catch (e) {
      this.#keep(key, () => {
        throw e;
      });
      throw e;
    }
  }
  #keep(key, give) {
    if (this.#isLate()) [this.#key, this.#give] = [key, give];
  }
}
