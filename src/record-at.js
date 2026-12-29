import fs from 'node:fs';
import { PropertyReads, isPart } from './property-reads.js';
import { RecordingReader } from './recording.js';

// Finds the record an item was made from in the files of one recording. `mark` is its process, stream and sequence.
// A value that was read by name has no record of its own: it comes back as if getItem() had been called.
export function recordAt(files, [process, stream, sequence]) {
  const byName = isPart(sequence) && new PropertyReads();
  const reader = new RecordingReader();
  const piece = Buffer.alloc(8 << 20);
  const whole = Math.floor(sequence);
  const wanted = (r) => {
    if (r.process !== process || r.stream !== stream) return false;
    if (!byName) return r.sequence === sequence;
    if (r.sequence === whole) return true;
    addTo(byName, r);
    return false;
  };
  for (const [n, file] of files.entries()) {
    if (n) reader.nextPart();
    const fd = fs.openSync(file);
    try {
      for (let size; (size = fs.readSync(fd, piece));) {
        const found = reader.feed(Buffer.from(piece.subarray(0, size))).find(wanted);
        if (found) return byName ? readAt(byName, found, sequence) : found;
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  return null;
}

const THREAD = ''; // Only the records of one are looked at.
function addTo(reads, { kind, realm, sequence, fields }) {
  if (kind === 'ApiCall') reads.call(THREAD, realm, fields);
  else if (kind === 'AnswerText') reads.text(THREAD, realm, fields);
  else if (kind === 'Answers') return reads.answers(THREAD, realm, fields.value, sequence);
  return [];
}
function readAt(reads, record, sequence) {
  const read = addTo(reads, record).find(({ id }) => id === sequence);
  if (!read) return null;
  const { value, first } = read;
  const valueKind = value === undefined ? 'null' : 'string';
  const fields = { api: 'Storage', name: 'getItem', call: first, value, valueKind, arguments: [] };
  return { ...record, kind: 'ApiCall', sequence, fields };
}
