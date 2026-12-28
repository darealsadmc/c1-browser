import fs from 'node:fs';
import { RecordingReader } from './recording.js';

// Finds the record an item was made from in the files of one recording. `mark` is its process, stream and sequence.
export function recordAt(files, [process, stream, sequence]) {
  const reader = new RecordingReader();
  const piece = Buffer.alloc(8 << 20);
  const wanted = r => r.process === process && r.stream === stream && r.sequence === sequence;
  for (const [n, file] of files.entries()) {
    if (n) reader.nextPart();
    const fd = fs.openSync(file);
    try {
      for (let size; (size = fs.readSync(fd, piece));) {
        const found = reader.feed(Buffer.from(piece.subarray(0, size))).find(wanted);
        if (found) return found;
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  return null;
}
