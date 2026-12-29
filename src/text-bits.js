// Which three letters in a row a text has, as a few bits. A text that lacks one of those of a question cannot hold it,
// so it need not be read. Upper and lower case are one, by the rule regular expressions have for it.
const MOST_BITS = 20; // As a power of two
const FEWEST_BITS = 8;
const ROOM = 4; // Bits for each different three letters

let folded;
function foldTable() {
  folded = new Uint16Array(65536);
  for (let c = 0; c < 65536; c++) {
    const upper = String.fromCharCode(c).toUpperCase();
    const isOne = upper.length === 1 && !(c > 127 && upper.charCodeAt(0) < 128);
    folded[c] = isOne ? upper.charCodeAt(0) : c;
  }
  return folded;
}
const mix = (a, b, c) => Math.imul(Math.imul(Math.imul(a + 1, 0x9e3779b1) ^ b, 0x85ebca6b) ^ c, 0xc2b2ae35) >>> 12;

const seen = new Uint32Array(2 ** (MOST_BITS - 5));
/** The numbers of all three letters in a row, each once. */
function numbersOf(texts) {
  const fold = folded ?? foldTable();
  const out = [];
  for (const text of texts) {
    if (text.length < 3) continue;
    let [a, b] = [fold[text.charCodeAt(0)], fold[text.charCodeAt(1)]];
    for (let i = 2; i < text.length; i++) {
      const c = fold[text.charCodeAt(i)];
      const n = mix(a, b, c);
      [a, b] = [b, c];
      if (seen[n >>> 5] & (1 << (n & 31))) continue;
      seen[n >>> 5] |= 1 << (n & 31);
      out.push(n);
    }
  }
  for (const n of out) seen[n >>> 5] = 0;
  return out;
}

export function bitsOf(texts) {
  const numbers = numbersOf(texts);
  const power = Math.min(MOST_BITS, Math.max(FEWEST_BITS, Math.ceil(Math.log2(numbers.length * ROOM + 1))));
  const bits = new Uint8Array(2 ** (power - 3));
  for (const n of numbers) {
    const at = n & (2 ** power - 1);
    bits[at >>> 3] |= 1 << (at & 7);
  }
  return bits;
}

/** For the ways a text can be written: whether something with these bits can hold one of them. */
export function mayHold(spellings) {
  const wanted = spellings.map((text) => numbersOf([text]));
  return (bits) => {
    const mask = bits.length * 8 - 1;
    return wanted.some((numbers) =>
      numbers.every((n) => {
        const at = n & mask;
        return bits[at >>> 3] & (1 << (at & 7));
      }),
    );
  };
}
