// A recording without some of its requests, for a copy that leaves this computer. Each record of theirs becomes an
// empty one with the same number, so nothing counts as lost and everything else stays as it was written.
import { Buffer } from './platform.js';
import { EMPTY, MAGIC, recordBytes } from './record-writer.js';
import { KINDS, RecordingReader } from './recording.js';

const HEAD = 8; // Of a record: its size and its checksum
const OF_REQUESTS = /^(Network|SocketData$|CookieOutcome$)/;
const TOGETHER = 1000; // Milliseconds in which each page of a site is told of the same cookie

function* recordsIn(bytes) {
  for (let at = MAGIC.length; bytes.length - at >= 2 * HEAD;) {
    const end = at + HEAD + bytes.readUInt32LE(at);
    if (end > bytes.length || end < at + 2 * HEAD) return;
    yield { at, end, kind: KINDS[bytes.readUInt32LE(at + 12)] ?? '' };
    at = end;
  }
}
// The records of the network service and of the browser hold their values whole, so each can be read alone.
const readAlone = (bytes, { at, end }) =>
  new RecordingReader().feed(Buffer.concat([MAGIC, bytes.subarray(at, end)]))[0];
const cookieIn = ({ fields: { url, source, name, value } }) => JSON.stringify([url, source ?? [name, value]]);
export const markOf = ([process, stream, sequence], ms) => `${process}:${stream}:${sequence}:${ms}`;

/** `tasks`: requests by their number of the network service. `cookies`: records of cookies, by markOf(). */
export function leaveOut(parts, { tasks, cookies }) {
  if (!tasks.size && !cookies.size) return parts;
  const theirs = parts.map((bytes) =>
    [...recordsIn(bytes)]
      .filter(({ kind }) => OF_REQUESTS.test(kind))
      .map((place) => ({ ...place, record: readAlone(bytes, place) })),
  );
  const isMarked = (r) => cookies.has(markOf([r.process, r.stream, r.sequence], r.time / 1e6));
  const set = theirs
    .flat()
    .filter(({ kind, record }) => kind === 'CookieOutcome' && record && isMarked(record))
    .map(({ record }) => ({ cookie: cookieIn(record), ms: record.time / 1e6 }));
  const isOut = ({ kind, record }) => {
    if (kind !== 'CookieOutcome') return tasks.has(record.fields.task);
    const cookie = cookieIn(record);
    return set.some((s) => s.cookie === cookie && Math.abs(s.ms - record.time / 1e6) < TOGETHER);
  };
  return parts.map((bytes, n) => {
    const out = [];
    let from = 0;
    for (const place of theirs[n]) {
      if (!place.record || !isOut(place)) continue; // A damaged one is read by nobody
      out.push(bytes.subarray(from, place.at), recordBytes({ ...place.record, kind: EMPTY, fields: {} }));
      from = place.end;
    }
    return Buffer.concat([...out, bytes.subarray(from)]);
  });
}
