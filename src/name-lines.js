// The lines in which the C1 page leaves names for functions and VM handlers, and marks on rows, one JSON object
// each, in `C1 names.jsonl` of the profile. The browser adds them and says that a person wrote them;
// src/name-book.js takes them into the store. Runs in the C1 page as well.
//
//   { id, do: 'name', kind, script, start, end | opcode, name, note, refs, by, person, created }
//     kind: function, handler, or variable with the place of the name in its declaration
//   { id, do: 'check', of, agrees, why, by, person, created }
//   { id, do: 'mark', on, color, text, about, by, person, created }
//
// `on` is { script: SHA-256 of its text } or an event, { kind, name, at, mark }. The newest mark on the same thing
// counts, and one with neither colour nor text takes it away. `about` is what the row said: a page may have written it.

/** What a name may look like. Agents read names, and an agent may have taken one from a hostile page. */
export const isName = (text) => typeof text === 'string' && /^[A-Za-z_$][\w$. -]{0,59}$/.test(text);
export const LONGEST_NOTE = 1000;
export const MARK_COLORS = ['red', 'orange', 'yellow', 'green', 'blue'];
const SAME_MOMENT = 5000; // Milliseconds. Tells recordings apart, because the numbers of processes come back

const LONGEST_NAME = 2000; // Letters of an address or API name
const isText = (v, most) => typeof v === 'string' && v.length > 0 && v.length <= most;
const isPlace = (v) => Number.isInteger(v) && v >= 0;
const isThing = ({ kind, script, start, end, opcode }) =>
  /^[0-9a-f]{64}$/.test(script) &&
  isPlace(start) &&
  ((/^(function|variable)$/.test(kind) && isPlace(end) && end > start) || (kind === 'handler' && isText(opcode, 40)));
const isNote = (v) => v === undefined || v === null || (typeof v === 'string' && v.length <= LONGEST_NOTE);
const isRecord = (v) => Array.isArray(v) && v.length === 3 && v.every(isPlace);
const isMarked = (on) =>
  /^[0-9a-f]{64}$/.test(on?.script) ||
  (isText(on?.kind, 40) &&
    typeof on.name === 'string' &&
    on.name.length <= LONGEST_NAME &&
    Number.isFinite(on.at) &&
    (on.mark === undefined || isRecord(on.mark)));
const isColor = (v) => v === '' || MARK_COLORS.includes(v);
const isMark = ({ on, color, text, about }) =>
  isMarked(on) && isColor(color) && typeof text === 'string' && isNote(text) && isNote(about);

const nameOf = (item) => String(item.name ?? item.url ?? '').slice(0, LONGEST_NAME);

/** What a mark on this event is kept under. It means the same in the open browser, a file and a saved session. */
export const markedAs = (item) => ({
  kind: item.kind,
  name: nameOf(item),
  at: Math.round(item.at),
  ...(item.mark && { mark: [...item.mark] }),
});

/**
 * Whether a mark on `on` is one on this event. The record it came from decides. A request has none: there it is kind,
 * name and time, and of several that fit the caller takes the nearest.
 */
export function isSameEvent(on, item) {
  if (!on.kind || Math.abs(on.at - item.at) >= SAME_MOMENT) return false;
  if (on.mark || item.mark) return `${on.mark}` === `${item.mark}`;
  return on.kind === item.kind && on.name === nameOf(item);
}

// Only a store writes places. What is no list of sites must not count as one that names none.
const isPlaces = (v) => v === undefined || (Array.isArray(v) && v.every((site) => isText(site, 260)));

const isEntry = (e) =>
  isPlaces(e.place) &&
  isText(e.id, 64) &&
  isText(e.by, 60) &&
  !Number.isNaN(Date.parse(e.created)) &&
  ((e.do === 'name' && isThing(e) && isName(e.name) && isNote(e.note)) ||
    (e.do === 'check' && isText(e.of, 64) && typeof e.agrees === 'boolean' && isNote(e.why)) ||
    (e.do === 'mark' && isMark(e)));

function entryIn(line) {
  try {
    const entry = JSON.parse(line);
    return entry && typeof entry === 'object' && isEntry(entry) ? entry : null;
  } catch {
    return null;
  }
}

/**
 * The entries in a text of such lines: { names, checks, marks, read }. `read` is how many letters were used: a last
 * line without an end is not finished and is read the next time. What cannot be read is left out.
 */
export function readNameLines(text) {
  const read = text.lastIndexOf('\n') + 1;
  const entries = text.slice(0, read).split('\n').map(entryIn).filter(Boolean);
  const those = (what) => entries.filter((e) => e.do === what).map(({ do: _, refs, ...e }) => ({ ...e, person: e.person === true, ...(what === 'name' && { refs: Array.isArray(refs) ? refs.filter((r) => isText(r, 200)) : [] }) })); // prettier-ignore
  return { names: those('name'), checks: those('check'), marks: those('mark'), read };
}
