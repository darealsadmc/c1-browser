import fs from 'node:fs';
import { RecordingReader } from './recording.js';

// Finds the record an item was made from. `mark` is its process, stream and sequence.
export function recordAt(file, [process, stream, sequence]) {
  const reader = new RecordingReader(), fd = fs.openSync(file), piece = Buffer.alloc(8 << 20);
  try {
    for (let n; (n = fs.readSync(fd, piece));) { const r = reader.feed(Buffer.from(piece.subarray(0, n))).find(r => r.process === process && r.stream === stream && r.sequence === sequence); if (r) return r; }
  } finally { fs.closeSync(fd); }
  return null;
}
