// What core/src/taint answers about a trace, and that answer beside the one of src/taint.js.
import assert from 'node:assert/strict';
import { followFrom } from '../src/core.js';
import './built-core.js'; // Says where the core lies

const byName = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

export function fromCore(records, wanted, most) {
  const those = new Set(wanted);
  let n = 0;
  const asks = ({ isConstant }) => (!isConstant && those.has(n++) ? [] : null);
  const said = followFrom(records, { asks: wanted && asks, most });
  assert.ok(said, 'the core gave no answer');
  assert.equal(said.refused, 0, 'patterns that nobody could read');
  return said;
}
// What was repaired only in Rust, as it stands in the programs of the tests. core-sources.test.js says what is right.
const REPAIRED = [
  /\(\.\.\.(?:[^()[\],]|\([^()]*\)|\[[^\]]*\])*,/, // f(...a, b)
  /\(1, \.\.\.(?:new Set|e, 2)/, // g(a, ...b, c)
  /\.apply\(\[\], \[|push\.apply\(\w+, JSON/, // A list with constants
  /buffer\.slice|new Uint8Array\(r/,
  /\bat\b[^()]*\) =>/, // Where replace() found something
  /\bconst \[\w+\] = \[[^\]]*\]/, // What an iterator gives is the entry of the list, with the sources of each letter
  /\bBigInt\b/, // src/taint.js takes it for a source, and a place that it gives for one that was chosen.
];
export const isSameInBoth = (code) => !REPAIRED.some((pattern) => pattern.test(code));

function without(said, isOut) {
  const isOther = ([name]) => !isOut(name);
  const handed = said.handed.map(({ pieces, ...one }) => ({
    ...one,
    pieces: pieces.map(({ from, ...piece }) => ({ ...piece, from: from.filter(isOther) })),
  }));
  const isTold = ({ to, pieces }) => isOther([to]) && pieces.some(({ from }) => from.length);
  return { ...said, handed: handed.filter(isTold), read: said.read.filter(isOther), calls: undefined };
}
/** What src/taint.js says, without the constants and the function of the language that it takes for sources */
export const withoutLanguage = (said) =>
  without(said, (name) => /^(BigInt(\.as(Ui|I)ntN)?|global\.(NaN|Infinity))$/.test(name));
/** An answer without the function that src/taint.js calls unknown where an iterator of V8's goes through a list */
export const withoutIterators = (said) => without(said, (name) => name === 'unknown: a function');

/** Whether the second answer about a text names the sources of the first one, and others only as what it can hang on */
export function saysMore(a, b) {
  const letters = ({ pieces }) => pieces.flatMap(({ text, from }) => [...text].map((letter) => ({ letter, from })));
  const [before, now] = [letters(a), letters(b)];
  return (
    before.length === now.length &&
    now.every(({ letter, from }, n) => {
      const was = new Map(before[n].from);
      const isSame = ([name, how]) => was.get(name) === how || (how === 'maybe' && was.get(name) !== 'value');
      const names = new Set(from.map(([name]) => name));
      return letter === before[n].letter && from.every(isSame) && [...was.keys()].every((name) => names.has(name));
    })
  );
}

/** Both answers with the sources in the order of their names */
export function told({ handed, read, calls, steps, stopped, odd, ended, unhandled, unwatched }) {
  return {
    ended: ended !== undefined,
    unhandled: Object.entries(unhandled).sort(byName),
    unwatched: [...unwatched].sort(byName),
    handed: handed.map(({ pieces, isBytes = false, origins: _, ...one }) => ({
      ...one,
      isBytes,
      pieces: pieces.map(({ text, from, steps: between = null }) => ({
        text,
        from: [...from].sort(byName),
        steps: between && [...between],
      })),
    })),
    read: [...read].map(([name, at]) => [name, [...at].sort((a, b) => a - b)]).sort(byName),
    calls,
    steps,
    stopped,
    odd,
  };
}
