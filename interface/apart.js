// What two steps of the Diff view do not have in common, as further lines of the table of both sides. The comparison is
// that of src/run-diff.js; here it gets words, and of two bodies the place where they part.
import { textOf } from './unwrap.js';

const SHOWN = 200; // Letters or bytes from there on
const BEFORE = 20;
const VALUES = 5;
// These have a line of their own: the names of src/run-diff.js and what a side of the row has instead.
const LINES = { value: 'values', args: 'args', calls: 'calls', status: 'status', error: 'status', address: 'url' };
const BODIES = { 'sent content': 'upload', answer: 'body' };

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
function partOf(whole, at) {
  const from = Math.max(0, at - BEFORE);
  const part = whole.slice(from, at + SHOWN);
  return `${from ? '…' : ''}${typeof part === 'string' ? part : hex(part)}${at + SHOWN < whole.length ? '…' : ''}`;
}
/** [name, in a, in b] from the first letter on that is another one, or from the first byte when one is no text. */
export function whereTheyPart(name, a, b) {
  const texts = [a, b].map(textOf);
  const isText = texts.every((text) => typeof text === 'string');
  const [x, y] = isText ? texts : [a, b];
  let at = 0;
  while (at < x.length && x[at] === y[at]) at++;
  return [`${name}, differs from ${isText ? 'letter' : 'byte'} ${at + 1}`, partOf(x, at), partOf(y, at)];
}

const callSaid = (call) =>
  call
    ? [call.args?.length && `(${call.args.join(', ')})`, call.value]
        .filter((part) => part !== undefined && part !== 0)
        .join(' → ')
    : 'no such call';
function callsApart(pair) {
  const [x, y] = pair.map(callSaid);
  const name = `call ${(pair[0] ?? pair[1]).call}`;
  if (x !== y) return [name, x, y];
  if (pair[0].times) return [name, ...pair.map(({ times }) => `${x}  ${times} times`)];
  // Long ones that begin alike: only the letters from where they part.
  return [`${name}, differs from letter ${pair[0].from + 1}`, ...pair.map(({ text }) => text)];
}
// Of many values the first that is another one, with those behind it.
function valuesApart(a, b) {
  const [x, y] = [a, b].map(({ items }) => [...new Set(items.map((i) => i.value).filter((v) => v !== undefined))]);
  let at = 0;
  while (at < x.length && x[at] === y[at]) at++;
  return [`result, from value ${at + 1}`, ...[x, y].map((all) => all.slice(at, at + VALUES).join('\n'))];
}

/** [[name, in a, in b]] of the `fields` of a row of compareRuns; `sides` are its two sides as the detail shows them. */
export function apart({ fields = {}, a, b }, sides) {
  const isSeen = (name) => LINES[name] && String(sides[0]?.[LINES[name]]) !== String(sides[1]?.[LINES[name]]);
  return Object.entries(fields)
    .filter(([name]) => !isSeen(name))
    .flatMap(([name, pair]) => {
      const bodies = BODIES[name] && [a, b].map(({ kept }) => kept?.[BODIES[name]]);
      if (bodies?.every(Boolean)) return [[name, ...pair], whereTheyPart(name, ...bodies)];
      if (name === 'one call') return [callsApart(pair)];
      if (name === 'value') return [valuesApart(a, b)];
      return [[name, ...pair]];
    });
}
