// Where two texts part, for a row that shows both sides: the text before, the letter that is another one, and the rest.
const BYTE = 3; // Letters of a byte in hexadecimal digits: "0a "

const isLow = (text, at) => at > 0 && /[\uDC00-\uDFFF]/.test(text[at] ?? '') && /[\uD800-\uDBFF]/.test(text[at - 1]);

/**
 * [[before, letter, after] of x, the same of y], or null when they are the same. `letter` is empty where a text ends
 * first. With `isBytes` it is a whole byte of a text such as "…0a 1b".
 */
export function firstApart(x, y, isBytes = false) {
  if (x === y) return null;
  let at = 0;
  while (at < x.length && x[at] === y[at]) at++;
  if (isBytes) {
    const cut = x.startsWith('…') && y.startsWith('…') ? 1 : 0;
    const inside = Math.max(0, at - cut) % BYTE;
    at += inside === 2 ? 1 : -inside; // Behind the second digit comes the next byte
  }
  // Both halves of one sign, which only have a meaning together.
  else if (isLow(x, at) || isLow(y, at)) at--;
  return [x, y].map((text) => {
    const letter = isBytes
      ? text.slice(at, at + 2)
      : text.slice(at, at + String.fromCodePoint(text.codePointAt(at) ?? 0).length);
    return [text.slice(0, at), letter, text.slice(at + letter.length)];
  });
}
