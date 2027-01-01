// Somebody at the end of a list stays there while rows come in. The list glides to its new end: a jump at each new row
// looks as if the page were loaded again.
const SOON = 60; // Milliseconds in which about two thirds of the way are done
const MOST = 0.1; // Of the height in sight: from further away the list jumps to there first
const END = 24; // How near the end counts as there
const LEAVING = 500; // Milliseconds that the wheel may need to take the list away from its end
const still = matchMedia('(prefers-reduced-motion: reduce)');

export class ListEnd {
  #view;
  #at = null; // Where the list is while it glides, with the parts of a pixel that the page leaves out
  #put = 0; // What the page made of that
  #last = 0;
  #left = -Infinity;
  #isAsked = false; // Whether the next step is on its way. There are never two

  // `view`: the element that scrolls
  constructor(view) {
    this.#view = view;
    // Whoever presses or turns the wheel wants to look at something else.
    view.addEventListener('pointerdown', () => (this.#at = null), { passive: true });
    view.addEventListener('wheel', (e) => this.#turned(e.deltaY), { passive: true });
  }
  #turned(way) {
    this.#at = null;
    if (way < 0) this.#left = performance.now();
  }
  get #goal() {
    return this.#view.scrollHeight - this.#view.clientHeight;
  }
  // Another view, or a row that somebody went to, is not for this list to move.
  get #isMoving() {
    return this.#at !== null && Math.abs(this.#view.scrollTop - this.#put) < 2;
  }
  // To be asked before the list gets its new rows
  get isThere() {
    const { scrollTop } = this.#view;
    if (this.#isMoving) return true;
    return scrollTop > 0 && scrollTop > this.#goal - END && performance.now() - this.#left > LEAVING;
  }
  follow() {
    if (still.matches) this.#view.scrollTop = this.#goal;
    if (still.matches || this.#isMoving) return;
    this.#at = this.#put = this.#view.scrollTop;
    this.#last = performance.now();
    this.#ask();
  }
  #ask() {
    if (this.#isAsked) return;
    this.#isAsked = true;
    requestAnimationFrame((now) => {
      this.#isAsked = false;
      if (this.#isMoving) this.#move(now);
      else this.#at = null;
    });
  }
  #move(now) {
    const goal = this.#goal;
    const near = Math.max(this.#at, goal - this.#view.clientHeight * MOST);
    const at = goal - (goal - near) * Math.exp(Math.min(0, this.#last - now) / SOON);
    const isDone = goal - at < 0.5;
    this.#last = now;
    this.#view.scrollTop = isDone ? goal : at;
    this.#put = this.#view.scrollTop;
    this.#at = isDone ? null : at;
    if (!isDone) this.#ask();
  }
}
