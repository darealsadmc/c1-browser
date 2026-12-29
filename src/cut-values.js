// A long value is kept whole until its API has used up its share. After that the recording holds its beginning, and its
// kind says how long it was: "string, first part of 90000 characters". See docs/RECORDING.md.
const FIRST = /first part of (\d+) (bytes|characters)/;

/** How long a value really was of which only the beginning is there: { size, unit }; undefined for a whole one. */
export function cutOf(kind) {
  const [, size, unit] = FIRST.exec(kind ?? '') ?? [];
  return size && { size: Number(size), unit };
}
