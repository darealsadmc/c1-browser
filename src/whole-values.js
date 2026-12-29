// An event shows the beginning of a long value (`show` in src/engine.js). What is counted or put together by its value
// has to look at the whole one.
import { wholeOf } from './run-diff.js';

const SHOWN = 32; // Bytes of a value that an event always shows whole; of a text it is more
const isLong = (v) => v?.length > SHOWN;

/** What tells one call from another: its arguments and its answer, whole where they were kept. */
export function wholeKey(session, item) {
  const raw = session.raws.get(item.id);
  const long = raw && [raw.value, ...(raw.args ?? []).map((a) => a?.value ?? a)].some(isLong);
  return JSON.stringify([item.args, item.value, long && wholeOf(session, item)]);
}

/** How many answers were different. One that is no longer kept counts only when no other one begins like it. */
export function differentValues(session, items) {
  const kept = new Map(); // What an event shows -> the whole values that look like it
  for (const item of items) {
    if (item.value === undefined) continue;
    if (!kept.has(item.value)) kept.set(item.value, new Set());
    const raw = session.raws.get(item.id);
    if (raw) kept.get(item.value).add(isLong(raw.value) ? wholeOf(session, { id: item.id })[0] : '');
  }
  return [...kept.values()].reduce((n, whole) => n + Math.max(1, whole.size), 0);
}
