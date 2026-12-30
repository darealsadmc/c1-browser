// What stands in the text of a script in another way than it is meant: letters written as \x41, \/ or \", percent
// signs, base64, hex and lists of bytes between other code. The ways into a packing are those of src/unwrap.js.
import { lettersIn, plainBase64 } from './byte-text.js';
import { rewritten } from './letters.js';
import { leavesLater } from './unwrap.js';

const LAYERS = 3; // Of signs that stand for a letter: a script in a JSON text in a script
const AROUND = 1000; // Letters that go along with one that was written in another way
const RUN = /[\w+/-]{16,}={0,2}/g;
const NUMBER = String.raw`(?:0x[\da-f]{1,2}|-?\d{1,3})(?![\w.])`;
const LIST = new RegExp(String.raw`(?<![\w.])${NUMBER}(?:\s*,\s*${NUMBER}){7,}`, 'gi');
const PERCENT = /(?:%[\da-f]{2}|%u[\da-f]{4})+/gi;

function fromPercent(signs) {
  try {
    return decodeURIComponent(signs);
  } catch {
    return unescaped(signs); // escape() writes ü as %FC and я as %u044F
  }
}
const unescaped = (signs) =>
  signs.replace(/%u([\da-f]{4})|%([\da-f]{2})/gi, (_, long, short) => String.fromCharCode(parseInt(long ?? short, 16)));
const percent = (text) => rewritten(text, PERCENT, fromPercent);

const HEAD = 64; // Letters of base64 that are looked at first, whole groups of four
// UTF-8 without the signs that no text has; the last letter can be cut.
const TEXT = new RegExp(
  [
    String.raw`^(?:[\t-\r\x20-\x7f]|[\xc2-\xdf][\x80-\xbf]|[\xe0-\xef][\x80-\xbf]{2}|[\xf0-\xf4][\x80-\xbf]{3})*`,
    String.raw`(?:[\xc2-\xf4][\x80-\xbf]{0,2})?$`,
  ].join(''),
);
const isHex = (run) => /^(?:0x)?[\da-f]+$/i.test(run);
// Most long names in code are letters of base64 and stand for nothing. Trying to open each takes seconds for a large
// script, so the first bytes have to be those of a text or of a packing.
function mayOpen(run) {
  if (isHex(run)) return true;
  const letters = plainBase64(run);
  if (letters.length % 4 === 1) return false;
  const head = atob(letters.slice(0, Math.min(HEAD, letters.length - (letters.length % 4))));
  if (/^(?:H4sI|eJ|eN|eA|eF)/.test(letters)) return true; // gzip and deflate
  return TEXT.test(head);
}

/** Pieces around what was rewritten: { from, to }, each at most once. */
function around(places, length) {
  const out = [];
  for (const { at, size } of places) {
    const [from, to] = [Math.max(0, at - AROUND), Math.min(length, at + size + AROUND)];
    if (out.length && from <= out.at(-1).to) out.at(-1).to = to;
    else out.push({ from, to });
  }
  return out;
}

/**
 * Each text that is only there in another way, as { how, text, offsetOf(place in the text) }: the offset is that in
 * `source`. What the source holds as it is does not come again, but for the letters around a rewritten one.
 */
export async function* insideCode(source) {
  let text = source;
  let back = (at) => at; // Place in `text` -> place in the source
  const layers = [
    ...Array.from({ length: LAYERS }, () => ({ how: 'inside signs that stand for letters', to: rewritten })),
    { how: 'inside percent signs', to: percent },
  ];
  for (const { how, to } of layers) {
    const next = to(text);
    if (!next) continue;
    const before = back;
    back = (at) => before(next.offsetOf(at));
    ({ text } = next);
    const mine = back;
    for (const { from, to: end } of around(next.places, text.length))
      yield { how, text: text.slice(from, end), offsetOf: (at) => mine(from + at) };
  }
  for (const { 0: run, index } of [...text.matchAll(RUN), ...text.matchAll(LIST)]) {
    const isList = run.includes(',');
    if (!isList && !mayOpen(run)) {
      for (const letters of lettersIn(run)) yield { how: 'inside base64', text: letters, offsetOf: () => back(index) };
      continue;
    }
    const leaves = await leavesLater(isList ? run.split(',').map(Number) : run);
    for (const { text: inner, opened, at, numbers } of leaves) {
      const [, packing] = /\(([^()]+)\)/.exec(at) ?? [];
      if (packing && !opened && !numbers)
        yield { how: `inside ${isList ? 'a list of bytes' : packing}`, text: inner, offsetOf: () => back(index) };
    }
  }
}
