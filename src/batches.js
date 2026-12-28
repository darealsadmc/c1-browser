// Cuts a recording into pieces that depend only on what is in it. A session numbers events in the order it learns of
// them, and what comes in one piece is told together. With pieces cut anywhere, event 5 of one answer would be another
// event in the next, because a growing recording is read by whoever asks, whenever they ask.
import { Buffer } from './platform.js';

export const PIECE_MS = 250; // How much time one piece covers
const SPAN = PIECE_MS * 1e6; // The recorder's clock counts nanoseconds.
const MOST = 4 << 20;
const START = 8; // The first bytes of a file say what it is.
const HEAD = 32;

export class Batches {
  #held = Buffer.alloc(0);
  #scanned = START; // How far `held` has been looked through
  #begun; // The time of the first record in `held`
  #broken = false;
  newest; // The time of the last whole record, in nanoseconds

  // The pieces that are finished.
  *add(bytes) {
    this.#held = this.#held.length ? Buffer.concat([this.#held, bytes]) : bytes;
    while (!this.#broken && this.#scanned + HEAD <= this.#held.length) {
      const end = this.#scanned + 8 + this.#held.readUInt32LE(this.#scanned);
      // A damaged length: from here on nobody knows where records begin. The reader says so.
      if (end < this.#scanned + HEAD) this.#broken = true;
      if (this.#broken || end > this.#held.length) break;
      const time = Number(this.#held.readBigUInt64LE(this.#scanned + 24));
      if (this.#begun !== undefined && (time > this.#begun + SPAN || this.#scanned >= MOST)) {
        const at = this.#scanned;
        yield this.#cut(at);
        this.#begun = time;
        this.#scanned = end - at;
      } else {
        this.#begun ??= time;
        this.#scanned = end;
      }
      this.newest = time;
    }
    if (this.#broken) yield this.#cut(this.#held.length);
  }
  #cut(at) {
    const piece = this.#held.subarray(0, at);
    this.#held = this.#held.subarray(at);
    this.#scanned = 0;
    this.#begun = undefined;
    return piece;
  }

  // The whole records that wait for the end of their piece. Only right when nothing more follows soon.
  quiet() {
    return this.#begun === undefined ? undefined : this.#cut(this.#scanned);
  }
  // Everything, also half a record: the file is over.
  end() {
    const rest = this.#cut(this.#held.length);
    this.#scanned = START;
    this.#broken = false;
    return rest;
  }
}
