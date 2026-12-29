// What check_readable answers about two runs of src/twin-run.js: what was compared, and what was not.
import { fromPage } from './untrusted.js';

const SHOWN = 20;
const LONG = 400; // Characters of a line
const KINDS = {
  read: 'reads from the browser',
  call: 'calls of the browser',
  write: 'values given to the browser',
  time: 'questions for the time or a random number',
  back: 'steps of functions that the browser called',
  global: 'variables at the top and properties put on window',
  result: 'calls and expressions after it',
  end: 'errors that ended it',
};
const cut = (text) => (text.length > LONG ? `${text.slice(0, LONG)}... (${text.length} characters)` : text);
const line = (text) => fromPage('script', { text: text === null ? 'nothing more' : cut(text) });

const ALWAYS = [
  'The browser was a stand-in that gives both the same made-up answers, so ways that need real answers were not taken',
  'Of errors that the language itself throws only the kind was compared, because their words hold names of variables',
  'Of functions the names and the text were not compared, because a readable script has others',
];

// The first line of the answer. It is only a plain `same` when every function ran, something of it could be seen, and
// nothing was left out.
export function verdict(state, reach, isEmpty) {
  const ran = reach ? `${reach.ran} of ${reach.all} functions reached` : 'how many functions ran is not known';
  if (state === 'undecided') return `undecided, ${ran}`;
  if (state === 'different') return state;
  if (state === 'same so far') return `same only in what was compared, ${ran}`;
  if (isEmpty) return `same, but nothing that it did shows, ${ran}`;
  if (reach?.all === 0) return 'same, it has no functions';
  const isWhole = !!reach && reach.ran === reach.all;
  return `${isWhole ? 'same' : 'same only where it ran'}, ${ran}`;
}

/** `found` comes from twins() with `isCounted`. `isAlone`: globals were left out. */
export function twinSaid(found, { isAlone }) {
  const { state, why, counts, missing, first, original, readable, reach, byText, gaps = [] } = found;
  if (!original) return { state, why };
  const notes = [...ALWAYS];
  if (original.functions)
    notes.push(
      `${original.functions} functions that it leaves, hands over or gives back were called with nothing, with 1, 2, 3 and with a text and 0`,
    );
  const left = isAlone ? [['Variables at the top, because no other script uses them', 1], ...gaps] : gaps;
  const isOpen = state === 'same' && left.length > 0;
  const isEmpty = counts.size === 0;
  if (reach?.all)
    notes.push('A function is reached when it began once. That does not say that every way in it was taken');
  if (!first && !reach)
    notes.push(
      'The run that counts functions did something else than the first, as it does when a script looks at its own text',
    );
  if (byText)
    notes.push(
      `${byText} lines were left out, because they also differ when the original is only printed anew: it looks at its own text or places in it`,
    );
  if (original.lines.some(([kind]) => kind === 'end') && !first)
    notes.push('The original ended with an error here. What comes after that place did not run in either');
  if (first && original.lines[first.at]?.[0] === 'global' && original.lines.some(([kind]) => kind === 'end'))
    notes.push(
      'The original ended with an error, and the first difference is a variable at the top. If it held the state of a flattened loop, deobfuscate does not keep its value there; only_script leaves such variables out',
    );
  return {
    state: verdict(isOpen ? 'same so far' : state, reach, isEmpty),
    ...(why && { why }),
    done: Object.keys(KINDS).flatMap((kind) => (counts.has(kind) ? [`${counts.get(kind)} ${KINDS[kind]}`] : [])),
    ...(left.length &&
      !first && { not_compared: left.map(([what, times]) => (times > 1 ? `${what}, ${times} times` : what)) }),
    ...(first && {
      first_difference: {
        before: first.before.map(line),
        first: line(first.original),
        second: line(first.readable),
        same_until: first.at,
      },
    }),
    ...(first && { lines: { first: original.lines.length, second: readable.lines.length } }),
    ...(missing.length && {
      missing: {
        total: missing.length,
        note: 'Names that neither the script nor the stand-in has. Reading one fails in both',
        items: missing.slice(0, SHOWN).map((name) => fromPage('script', { name })),
      },
    }),
    notes,
  };
}
