// What is known of the registers of all functions that ran, where nearly all of them have the same to say. Only what is
// something else takes any room: a large trace has millions of functions, and each of their registers is written again
// and again.
export class Registers {
  #frames = new Map(); // Number of a frame -> name of a register -> what is known of it
  #usual;
  constructor(usual) {
    this.#usual = usual;
  }
  get(frame, name) {
    return this.#frames.get(frame)?.get(name) ?? this.#usual;
  }
  set(frame, name, known) {
    const own = this.#frames.get(frame);
    if (own) own.set(name, known);
    else if (known !== this.#usual) this.#frames.set(frame, new Map([[name, known]]));
  }
}
