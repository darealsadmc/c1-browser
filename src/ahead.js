// Reads a recording a little ahead of what is told. Each process writes for itself, and the browser puts down what it
// gets from them one after the other, so the record of a page can stand behind the first ones of a frame in it. Who
// decides whether something may be told has to know every page that was there at that time.
import { RecordingReader } from './recording.js';

const APART = 250e6; // Nanoseconds. In real recordings up to 68 ms were seen

export class Ahead {
  #reader = new RecordingReader();
  #pieces = []; // [{ records, end }] that were read and not taken yet
  #newest = 0;
  #hear;
  /** `hear(record)` is given each RealmBegin as soon as it is read. */
  constructor(hear) {
    this.#hear = hear;
  }

  add(bytes) {
    const records = this.#reader.feed(bytes);
    for (const r of records) {
      this.#newest = Math.max(this.#newest, r.time);
      if (r.kind === 'RealmBegin') this.#hear(r);
    }
    this.#pieces.push({ records, end: this.#newest });
  }
  /**
   * The records of each piece that can be decided now, piece by piece as they were added: those with a record behind
   * them that is late enough. `isOver`: all of them. Only who reads the file can say that nothing more is there. No
   * clock can, because the rest of a long piece may be waiting to be read.
   */
  *take(isOver = false) {
    while (this.#pieces.length) {
      const [{ records, end }] = this.#pieces;
      if (!isOver && this.#newest - end < APART) return;
      this.#pieces.shift();
      yield records;
    }
  }

  // What EngineItems asks of its reader. It is fed with the records themselves.
  feed(records) {
    return records;
  }
  nextPart() {
    this.#reader.nextPart();
  }
  finish() {
    return this.#reader.finish();
  }
  get problems() {
    return this.#reader.problems;
  }
}
