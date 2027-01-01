// How often something happened. The recorder writes a repeated call the 1st, 2nd, 4th, 8th... time, each time with
// how often it was by then.
// An event therefore holds only the calls since the record before it, so that adding events up is right wherever a
// file was cut.
export const newCalls = (count) => (count > 1 && (count & (count - 1)) === 0 ? count / 2 : count);

// The calls one event stands for. "Kept reading" repeats what the recorder's own total says, so it adds nothing.
export const callsOf = (item) => (item.how === 'kept reading' ? 0 : (item.count ?? 1));
export const callsIn = (items) => items.reduce((n, i) => n + callsOf(i), 0);

// A request that ended in a network error, or with an answer that says no.
export const isFailed = (item) => !!item.error || item.status >= 400;

/** How many requests had a code of 4xx or 5xx, and how many a network error. One request can have both. */
export const failuresIn = (requests) => ({
  client: requests.filter((i) => i.status >= 400 && i.status < 500).length,
  server: requests.filter((i) => i.status >= 500).length,
  net: requests.filter((i) => i.error).length,
});
// The same for agents, without what there was none of. `failed` is the field for all of them together.
export function failuresSaid(requests, failed) {
  const { client, server, net } = failuresIn(requests);
  const all = { [failed]: requests.filter(isFailed).length, answers_4xx: client, answers_5xx: server, net_errors: net };
  return Object.fromEntries(Object.entries(all).filter(([, n]) => n));
}

// Without a single run the recording has no CPU time at all, which is not the same as 0 ms.
export const isSampled = (items) => items.some((i) => i?.kind === 'run');

// In newer recordings the engine says afterwards how often the line did the same once more: { n, until }. Those calls
// lie between the
// event and `until`, so in a stretch of time they only count when it ends later.
export const againOf = (item, end = Infinity) => (item.again && item.again.until < end ? item.again.n : 0);
export const allCallsIn = (items, end) => callsIn(items) + items.reduce((n, i) => n + againOf(i, end), 0);

/**
 * How many answers were different. An event shows the beginning of a long one, so `digestOf` says which it was, and
 * nothing for a short one or one that is no longer kept: that counts only when no other one begins like it.
 */
export function differentIn(items, digestOf = (item) => item.digest) {
  const digests = new Map(); // What an event shows -> the digests of the long values that look like it
  for (const item of items) {
    if (item.value === undefined) continue;
    if (!digests.has(item.value)) digests.set(item.value, new Set());
    const digest = digestOf(item);
    if (digest) digests.get(item.value).add(digest);
  }
  return [...digests.values()].reduce((n, long) => n + Math.max(1, long.size), 0);
}

// The recorder also counts every call of every API on a thread, whoever called. It writes that number at the 1st,
// 2nd, 4th,
// 8th... call. Older recordings have nothing more, so what is known is a least number too, and more than half of the
// true one. These
// become short notes: how many calls of an API a page made in a tenth of a second. For newer ones see last-counts.js.
const STEP = 100;
export class Totals {
  #last = new Map();
  // The note for one record, or nothing when it brings no new calls.
  add(thread, api, total, time) {
    const key = `${thread}:${api}`;
    const n = total - (this.#last.get(key) ?? 0);
    if (!(n > 0)) return undefined;
    this.#last.set(key, total);
    return { n, time: Math.floor(time / STEP) * STEP };
  }
}
