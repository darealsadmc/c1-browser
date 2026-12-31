// Whether a page still does something, by what the recorder writes meanwhile. A timer that reads, sends and stores
// nothing new is heard of as well: its turn, how long it ran, how often it did what it did before, and with a trace the
// few steps that it took. An animation is told the time for each picture, which is kept for a replay (Answers). Such a
// page never rests, and nobody would miss what it does. What a page asks for the first time is an ApiCall too.
import fs from 'node:fs';
import { KINDS } from './recording.js';

const IDLE = new Set(['Answers', 'Turns', 'Run', 'Counts']);
const FEW = 1 << 14; // Bytes of steps between two looks. Code that calculates writes megabytes
const MAGIC = 8; // Bytes in front of the first record
const HEAD = 16; // Of each record: its size without the first 8 bytes, a checksum, the process and the kind
const PIECE = 1 << 16;

export class RecordedWork {
  #file;
  #at = MAGIC; // Where the next record begins
  #piece = Buffer.alloc(PIECE);
  constructor(file) {
    this.#file = file;
  }
  /** Whether anything but idle turns was written since the last time. What is not whole yet is looked at next time. */
  hasMore() {
    const fd = fs.openSync(this.#file);
    try {
      return this.#look(fd, fs.fstatSync(fd).size);
    } finally {
      fs.closeSync(fd);
    }
  }
  // Goes from record to record without what is in them, because a trace can be larger than the memory.
  #look(fd, size) {
    let isWork = false;
    let steps = 0;
    let [from, to] = [0, 0]; // The part of the file that is in the piece
    while (this.#at + HEAD <= size) {
      if (this.#at < from || this.#at + HEAD > to) {
        from = this.#at;
        to = from + fs.readSync(fd, this.#piece, 0, PIECE, from);
        if (to < from + HEAD) break;
      }
      const length = this.#piece.readUInt32LE(this.#at - from);
      const end = this.#at + 8 + length;
      if (!length || end > size) break;
      const kind = KINDS[this.#piece.readUInt32LE(this.#at - from + 12)];
      if (kind === 'Steps') steps += length;
      else isWork ||= !IDLE.has(kind);
      this.#at = end;
    }
    return isWork || steps > FEW;
  }
}
