// Looks for a word in everything a row says. Hundreds of thousands of events are looked through at every letter that
// somebody types, and most of them say the same but for their value: the same call from the same line. What they say is
// put together once for all of them, and a word is looked for in it once.
import { fileOf, opOf, targetOf, valueOf } from './format.js';
import { givenNames, givenTo } from './names.js';

// The name in the file and the one somebody gave it, each a text of its own.
export const functionNames = ({ who }) => [who?.fn, who?.range && givenTo(who.script, who.range[0])].filter(Boolean);

// What stands before the value and behind it. The code of a script, which the search asks about, has no row.
const linesOf = (i) => [
  i.kind === 'code' ? [] : [opOf(i), targetOf(i)],
  [...functionNames(i), i.who && fileOf(i.who), i.who?.url, i.url, i.group, i.domain],
];
const joined = (lines) => lines.filter(Boolean).join('\n').toLowerCase();

// All that linesOf() reads of an event. This is put together much quicker than what is said.
const whoOf = (who) => (who ? `${who.script}\0${who.fn}\0${who.url}\0${who.inline}\0${who.range?.[0]}` : '');
const keyOf = (i) =>
  `${i.kind}\0${i.name}\0${i.how}\0${i.url}\0${i.method}\0${i.removes}\0${i.group}\0${i.domain}\0${whoOf(i.who)}`;

let areReplaced = false;
let names = givenNames();
let byKey = new Map(); // Of keyOf() -> { number, before, behind, text }
let events = []; // By number: the event as it was looked at,
let known = []; // and what it says

/**
 * Forgets the events of before. `areReplaced`: an event that changes becomes another object, as in the page, so what it
 * says need not be looked at again.
 */
export function forgetEvents(more = {}) {
  ({ areReplaced = areReplaced } = more);
  names = givenNames();
  byKey = new Map();
  events = [];
  known = [];
}

function saidBy(i) {
  if (areReplaced && events[i.id] === i) return known[i.id];
  const key = keyOf(i);
  let said = byKey.get(key);
  if (!said) {
    const [before, behind] = linesOf(i).map(joined);
    byKey.set(key, (said = { number: byKey.size, before, behind, text: `${before}\n${behind}` }));
  }
  if (areReplaced && i.id !== undefined) {
    events[i.id] = i;
    known[i.id] = said;
  }
  return said;
}
/** Does the work for events that just came, so that the first letter somebody types has not to wait for it. */
export function knowEvents(items) {
  if (areReplaced) items.forEach(saidBy);
}

const now = () => names === givenNames() || forgetEvents();
const whole = (fits) => (i) => {
  now();
  const { before, behind } = saidBy(i);
  return fits([before, valueOf(i).toLowerCase(), behind].filter(Boolean).join('\n'));
};
// The same answer for `fits` of a part that does not go over the end of a line.
const inLines = (fits) => {
  let of = byKey;
  let hits = [];
  return (i) => {
    now();
    const said = saidBy(i);
    if (of !== byKey) [of, hits] = [byKey, []];
    return (hits[said.number] ??= fits(said.text)) || fits(valueOf(i).toLowerCase());
  };
};
/** Item -> whether this word, in small letters, stands in what its row says. */
export function wordFits(word) {
  const fits = (text) => text.includes(word);
  return word.includes('\n') ? whole(fits) : inLines(fits);
}
// What can match the end of a line, or be true only at one.
const OVER_LINES = /\\[^bdw.\\/|()[\]{}+*?-]|[\^$\0-\x1f]|\(\?/; // eslint-disable-line no-control-regex
/** The same for a pattern, which sees all of it as one text with a line for each part. */
export function patternFits(pattern) {
  const fits = (text) => pattern.test(text);
  return OVER_LINES.test(pattern.source) ? whole(fits) : inLines(fits);
}
