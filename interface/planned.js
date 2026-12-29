// One thing that is to be done soon, such as drawing the page. Asked for several times, it is done once, at the
// earliest of the times: whoever waits for something slow must not hold up what is ready now.
export class Planned {
  #act;
  #timer = 0;
  #at = Infinity;

  constructor(act) {
    this.#act = act;
  }
  in(ms) {
    const at = performance.now() + ms;
    if (at >= this.#at) return;
    this.cancel();
    this.#at = at;
    this.#timer = setTimeout(() => {
      this.cancel();
      this.#act();
    }, ms);
  }
  cancel() {
    clearTimeout(this.#timer);
    this.#at = Infinity;
  }
}
