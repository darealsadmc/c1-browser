// The lines in which the C1 page leaves names for functions and VM handlers, one JSON object each, in `C1 names.jsonl`
// of the profile. The browser adds them and says that a person wrote them; src/name-book.js takes them into the store.
// Runs in the C1 page as well.
//
//   { id, do: 'name', kind, script, start, end | opcode, name, note, refs, by, person, created }
//   { id, do: 'check', of, agrees, why, by, person, created }

/** What a name may look like. Agents read names, and an agent may have taken one from a hostile page. */
export const isName = (text) => typeof text === 'string' && /^[A-Za-z_$][\w$. -]{0,59}$/.test(text);
export const LONGEST_NOTE = 1000;

const isText = (v, most) => typeof v === 'string' && v.length > 0 && v.length <= most;
const isPlace = (v) => Number.isInteger(v) && v >= 0;
const isThing = ({ kind, script, start, end, opcode }) =>
  /^[0-9a-f]{64}$/.test(script) &&
  isPlace(start) &&
  ((kind === 'function' && isPlace(end) && end > start) || (kind === 'handler' && isText(opcode, 40)));
const isNote = (v) => v === undefined || v === null || (typeof v === 'string' && v.length <= LONGEST_NOTE);
const isEntry = (e) =>
  isText(e.id, 64) &&
  isText(e.by, 60) &&
  !Number.isNaN(Date.parse(e.created)) &&
  (e.do === 'name'
    ? isThing(e) && isName(e.name) && isNote(e.note)
    : e.do === 'check' && isText(e.of, 64) && typeof e.agrees === 'boolean' && isNote(e.why));

function entryIn(line) {
  try {
    const entry = JSON.parse(line);
    return entry && typeof entry === 'object' && isEntry(entry) ? entry : null;
  } catch {
    return null;
  }
}

/**
 * The entries in a text of such lines: { names, checks, read }. `read` is how many letters were used: a last line
 * without an end is not finished and is read the next time. What cannot be read is left out.
 */
export function readNameLines(text) {
  const read = text.lastIndexOf('\n') + 1;
  const entries = text.slice(0, read).split('\n').map(entryIn).filter(Boolean);
  const those = (what) => entries.filter((e) => e.do === what).map(({ do: _, refs, ...e }) => ({ ...e, person: e.person === true, ...(what === 'name' && { refs: Array.isArray(refs) ? refs.filter((r) => isText(r, 200)) : [] }) })); // prettier-ignore
  return { names: those('name'), checks: those('check'), read };
}
