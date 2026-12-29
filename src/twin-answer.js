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
const sum = (counts) => counts.values().reduce((all, n) => all + n, 0);
const cut = (text) => (text.length > LONG ? `${text.slice(0, LONG)}... (${text.length} characters)` : text);
const line = (text) => fromPage('script', { text: text === null ? 'nothing more' : cut(text) });

const ALWAYS = [
  'The browser was a stand-in that gives both the same made-up answers, so ways that need real answers were not taken',
  'Of errors that the language itself throws only the kind was compared, because their words hold names of variables',
  'Functions were compared by what they do when called, not by their text',
];

/** `found` comes from twins(). `isAlone`: globals were left out. */
export function twinSaid({ state, why, counts, missing, first, original, readable }, { isAlone }) {
  if (!original) return { state, why };
  const notes = [...ALWAYS];
  const { functions, functionsLeft, waiting } = original;
  if (functions)
    notes.push(
      `${functions} functions at the top or in objects there were called with nothing, with 1, 2, 3 and with a text and 0`,
    );
  if (functionsLeft) notes.push(`${functionsLeft} more functions there were not called`);
  if (waiting) notes.push(`${waiting} functions that the browser was given were not called`);
  if (isAlone) notes.push('Variables at the top were not compared, because no other script uses them');
  const isEmpty = counts.size === 0;
  if (state === 'same' && isEmpty) notes.push('Neither script did anything that shows, so this says little');
  if (original.lines.some(([kind]) => kind === 'end') && !first)
    notes.push('The original ended with an error here. What comes after that place did not run in either');
  if (first && original.lines[sum(counts)]?.[0] === 'global' && original.lines.some(([kind]) => kind === 'end'))
    notes.push(
      'The original ended with an error, and the first difference is a variable at the top. If it held the state of a flattened loop, deobfuscate does not keep its value there; only_script leaves such variables out',
    );
  return {
    state,
    ...(why && { why }),
    done: Object.keys(KINDS).flatMap((kind) => (counts.has(kind) ? [`${counts.get(kind)} ${KINDS[kind]}`] : [])),
    ...(first && {
      first_difference: {
        before: first.before.map(line),
        first: line(first.original),
        second: line(first.readable),
        same_until: sum(counts),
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
