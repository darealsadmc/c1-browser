// How a text came to a page: from an API, a server, a message or a WASM module, or whether the page only used it there.
import { PACKING } from './flows.js';

// Two records of one thread are in the order of their numbers, also when the clock did not move between them.
export const inOrder = (a, b) => a.at - b.at || (a.item?.mark?.[2] ?? 0) - (b.item?.mark?.[2] ?? 0);

function wayIn({ kind, group, how, by }, { where }) {
  if (kind === 'store') return by === 'server' ? 'server' : undefined;
  if (kind === 'take') return where === 'value' && how !== 'set' ? (group === PACKING ? 'packed' : 'read') : undefined;
  if (kind === 'send') {
    if (where === 'message received') return 'message';
    return where.startsWith('answer') ? 'server' : undefined;
  }
  if (kind === 'message') return how === 'received' ? 'message' : undefined;
  if (kind !== 'wasm') return undefined;
  const cameOut = how === 'called into' ? where === 'result' : where !== 'result';
  return cameOut ? 'module' : undefined;
}

// `hits` are those of occurrences.js. One entry for each place in time. A request has two: when it was sent and when
// its answer had come.
export const momentsOf = (list) =>
  list.flatMap(({ item, at, hits }) => {
    // The name of a function is no value, that of a cookie is.
    const values = hits.filter((h) => h.where !== 'name' || item.kind === 'store');
    return [...Map.groupBy(values, (h) => h.came ?? at)].map(([when, same]) => ({ item, at: when, hits: same }));
  });

// A call that was given the text did not bring it, even if it also gave it back.
export function wayOf(item, hits) {
  if (item.kind !== 'send' && hits.some((h) => /^argument/.test(h.where) && !wayIn(item, h))) return undefined;
  return hits.map((h) => wayIn(item, h)).find(Boolean);
}
