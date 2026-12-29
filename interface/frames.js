// The messages of a WebSocket or a data channel that the page shows: the first ones and the newest, because the first
// say what was agreed on, and a page can send thousands behind the one that matters.
const SHOWN = 200;

/** The messages to show of `all` that are in memory. */
export const endsOf = (all) => (all.length > SHOWN ? [...all.slice(0, SHOWN / 2), ...all.slice(-SHOWN / 2)] : [...all]);

/** The same as lines: { first, last, left } for a list of which `left` messages in the middle are missing. */
export function aroundTheGap(list, total = list.length) {
  const half = Math.ceil(list.length / 2);
  const left = Math.max(0, total - list.length);
  return left ? { first: list.slice(0, half), last: list.slice(half), left } : { first: list, last: [], left };
}
