// A page can send the same thing twice: to the same address, with the same bytes. Which one a person asked for, and
// which text in a trace belongs to it.
import { Buffer } from './platform.js';
import { callersOf } from './callers.js';

const SENDS = /(fetch|sendBeacon|send|open)$/;
const WAYS_OUT = /(fetch|sendBeacon|send|open|set \w+|Request|Blob|postMessage)$/;
/** Whether something handed to this left the script, and was not only written in another way, as by JSON.stringify. */
export const isWayOut = (to) => WAYS_OUT.test(to);

const plain = (url) => url.split('#')[0];

/** The requests of a recording that are like this one, itself among them, in the order in which they were sent. */
export function equalTo(opened, item) {
  const { items, bodies } = opened.session;
  const bodyOf = (i) => bodies.get(i.id)?.upload ?? Buffer.alloc(0);
  const isSame = (i) =>
    i === item ||
    (i.kind === 'send' &&
      !i.veiled &&
      i.method === item.method &&
      i.sent === item.sent &&
      plain(i.url) === plain(item.url) &&
      callersOf(i).length > 0 &&
      Buffer.compare(bodyOf(i), bodyOf(item)) === 0);
  return items.filter(isSame).sort((a, b) => a.at - b.at || a.id - b.id);
}

/** { number, of }: which one of its equals the request is among those that this script sent. 0: it is not known. */
export function placeAmong(opened, equal, item, script) {
  const isBy = (i) => callersOf(i).some((w) => opened.scriptOf(opened.session.scripts[w.script])?.script === script);
  const own = equal.filter(isBy);
  return own.includes(item) ? { number: own.indexOf(item) + 1, of: own.length } : { number: 0, of: equal.length };
}

/**
 * The text that belongs to the request, from `handed`: every { to } that took a text like it, in order. A trace can end
 * after the request, so it may hold fewer of them than the recording. { isUnsure: true } when they do not fit, or when
 * the one in question could have gone another way than the others did.
 */
export function chosenOf(handed, { number, of } = { number: 1, of: 1 }) {
  if (of < 2) return {};
  const out = handed.filter((h) => isWayOut(h.to));
  // One request can go through a Blob and sendBeacon, and the next one through fetch.
  const ways = Map.groupBy(out, (h) => (SENDS.test(h.to) ? 'sent' : h.to));
  const lists = [...ways.values()];
  const all = [ways.get('sent'), ...lists].find((list) => list?.length === of);
  if (number > 0 && all) return { chosen: all[number - 1] };
  const list = ways.get('sent') ?? lists[0];
  const isAmong = number > 0 && list && lists.every(({ length }) => length >= number && length < of);
  if (isAmong) return { chosen: number === 1 ? out[0] : list[number - 1] };
  return { isUnsure: true };
}
