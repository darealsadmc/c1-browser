// An event shows the beginning of a long value (`show` in src/engine.js). What is counted or put together by its value
// has to look at the whole one.
import { differentIn } from './counts.js';
import { md5 } from './digests.js';
import { wholeOf } from './run-diff.js';

const SHOWN = 32; // Bytes of a value that an event always shows whole; of a text it is more
const isLong = (v) => v?.length > SHOWN;

/** What tells one call from another: its arguments and its answer, whole where they were kept. */
export function wholeKey(session, item) {
  const raw = session.raws.get(item.id);
  const long = raw && [raw.value, ...(raw.args ?? []).map((a) => a?.value ?? a)].some(isLong);
  return JSON.stringify([item.args, item.value, long && wholeOf(session, item)]);
}

/** A long answer as MD5, as long as it is kept; undefined for a short one, which an event shows whole. */
export function digestOf(session, item) {
  const value = session.raws.get(item.id)?.value;
  if (!isLong(value)) return undefined;
  return md5(typeof value === 'string' ? new TextEncoder().encode(value) : value);
}

/** How many answers were different, see differentIn. */
export const differentValues = (session, items) => differentIn(items, (item) => digestOf(session, item));
