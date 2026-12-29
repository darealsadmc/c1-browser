// What C1 says itself: its sentences and words, read from its own source. Two gates need it. One passes on nothing
// else, see without-contents.js. The other never changes it, see secrets.js. No page can add anything here.
import fs from 'node:fs';
import path from 'node:path';
import { BROWSER, LANGUAGE } from './standard.js';
import { KIND, tokenize } from './tokens.js';

// Pieces of C1's own sentences, from its source: the only free text that is passed on.
const PIECE = 5; // Letters. "Event " is one.
let phrases;
const literals = new Set(); // whole ones, also single words
const words = new Set(); // every word in them, in small letters
function ownPhrases() {
  if (phrases) return phrases;
  phrases = new Map(); // The first letters -> pieces
  const add = (text) => {
    if (text.length < PIECE || !text.includes(' ')) return;
    const key = text.slice(0, PIECE);
    if (!phrases.has(key)) phrases.set(key, new Set());
    phrases.get(key).add(text);
  };
  const folder = import.meta.dirname;
  for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(folder, file), 'utf8');
    const { size, starts, ends, kinds } = tokenize(text);
    for (let n = 0; n < size; n++) {
      if (kinds[n] !== KIND.string && kinds[n] !== KIND.template) continue;
      const quotes = kinds[n] === KIND.string ? /^['"]|['"]$/g : /^`|`$/g;
      const piece = text
        .slice(starts[n], ends[n])
        .replace(quotes, '')
        .replace(/\\(['"`\\])/g, '$1');
      if (kinds[n] === KIND.string) literals.add(piece);
      for (const [word] of piece.matchAll(/[A-Za-z]+/g)) words.add(word.toLowerCase());
      add(piece);
    }
  }
  return phrases;
}

/** Whether this is one whole text in quotes in the source. */
export const isOwnLiteral = (text) => !!ownPhrases() && literals.has(text);

// The pieces that cover most of a text: [{ at, piece }]. A long one at the front could tear the next apart.
export function coveredBy(text) {
  const own = ownPhrases();
  const best = new Uint32Array(text.length + 1);
  const chosen = new Array(text.length);
  for (let at = text.length - 1; at >= 0; at--) {
    best[at] = best[at + 1];
    for (const piece of own.get(text.slice(at, at + PIECE)) ?? []) {
      if (!text.startsWith(piece, at) || piece.length + best[at + piece.length] <= best[at]) continue;
      best[at] = piece.length + best[at + piece.length];
      chosen[at] = piece;
    }
  }
  const out = [];
  for (let at = 0; at < text.length; at += chosen[at]?.length ?? 1) if (chosen[at]) out.push({ at, piece: chosen[at] });
  return out;
}

/** Whether this is a word of C1's sentences, of JavaScript or of the browser's interfaces. */
export const isKnownWord = (word) => !!ownPhrases() && isWord(word.toLowerCase());

const LONGEST = 400; // Characters of a sentence, as far as one is looked for
const MOST_WORDS = 4;
let programs;
const isWord = (word) => {
  programs ??= new Set([...LANGUAGE, ...BROWSER].map((name) => name.toLowerCase()));
  return words.has(word) || programs.has(word);
};
/**
 * Whether text[begin, end) says nothing that C1 does not say itself: it lies inside one of its sentences, or it is up
 * to four whole words of C1, of JavaScript or of the browser's interfaces.
 */
export function isOwnAt(text, begin, end) {
  const own = ownPhrases();
  for (let at = begin; at >= 0 && begin - at < LONGEST; at--) {
    for (const piece of own.get(text.slice(at, at + PIECE)) ?? []) {
      if (at + piece.length >= end && text.startsWith(piece, at)) return true;
    }
  }
  const isWhole = begin === 0 || !/^\w\w/.test(text.slice(begin - 1, begin + 1));
  if (!isWhole || /^\w\w/.test(text.slice(end - 1, end + 1))) return false;
  const said = text.slice(begin, end).toLowerCase();
  const all = said.match(/[a-z]+/g) ?? [];
  return /^[a-z\s.,:;()'"/-]+$/.test(said) && all.length > 0 && all.length <= MOST_WORDS && all.every(isWord);
}
