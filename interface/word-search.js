// Looks for a word in everything a row says. Hundreds of thousands of events are looked through at every letter that
// somebody types, and most of them say the same but for their value: the same call from the same line. What they say is
// put together once for all of them, and a word is looked for in it once.
import { fileOf, opOf, targetOf, valueOf } from './format.js';
import { givenTo } from './names.js';
import { groupOf, groupsNow } from './event-groups.js';

// The name in the file and the one somebody gave it, each a text of its own.
export const functionNames = ({ who }) => [who?.fn, who?.range && givenTo(who.script, who.range[0])].filter(Boolean);

// What stands before the value and behind it. The code of a script, which the search asks about, has no row.
const linesOf = (i) => [
  i.kind === 'code' ? [] : [opOf(i), targetOf(i)],
  [...functionNames(i), i.who && fileOf(i.who), i.who?.url, i.url, i.group, i.domain],
];
const joined = (lines) => lines.filter(Boolean).join('\n').toLowerCase();

function saidBy(i) {
  const group = groupOf(i);
  if (!group.said) {
    const [before, behind] = linesOf(i).map(joined);
    group.said = { before, behind, text: `${before}\n${behind}` };
  }
  return group;
}

const whole = (fits) => (i) => {
  groupsNow();
  const { before, behind } = saidBy(i).said;
  return fits([before, valueOf(i).toLowerCase(), behind].filter(Boolean).join('\n'));
};
// The same answer for `fits` of a part that does not go over the end of a line.
const inLines = (fits) => {
  let of = groupsNow();
  let hits = [];
  return (i) => {
    const groups = groupsNow();
    if (of !== groups) [of, hits] = [groups, []];
    const { number, said } = saidBy(i);
    return (hits[number] ??= fits(said.text)) || fits(valueOf(i).toLowerCase());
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
