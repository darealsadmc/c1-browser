// Which characters a font has, found by measuring. For a font whose tables cannot be read here: not every browser lets
// a page unpack WOFF2. Behind the font stands one that has every character as an empty glyph of an odd width, so a
// character that is missing is as wide with the font as without it.
const EVERY = Uint8Array.fromBase64(
  [
    'AAEAAAAKAIAAAwAgT1MvMkD2ZZkAAAEoAAAAYGNtYXAAIQA0AAABkAAAAChnbHlmAAAAAAAAAcAAAAABaGVhZC3JiZoAAACsAAAANmhoZWEDIh2U',
    'AAAA5AAAACRobXR4HloAAAAAAYgAAAAGbG9jYQAAAAAAAAG4AAAABm1heHAAAwACAAABCAAAACBuYW1lALN2yAAAAcQAAAA8cG9zdAADAAAAAAIA',
    'AAAAIAABAAAAAQAAg2uWIl8PPPUAAwPoAAAAAOdZpF0AAAAA51mkXQAAAAAAAAAAAAAAAwACAAAAAAAAAAEAAAMg/zgAAB5aAAAAAAAAAAEAAAAA',
    'AAAAAAAAAAAAAAABAAEAAAACAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAx5aAZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'AAD///////////////8H////Pz8/PwAAAAD//wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAeWgAAAAAAAAAAAAEAAwAKAAAADAANAAAAAAAc',
    'AAAAAAAAAAEAAAAAABD//wAAAAEAAAAAAAAAAAAAAAAAAAAEADYAAQAAAAAAAQABAAAAAQAAAAAAAgABAAEAAwABBAkAAQACAAIAAwABBAkAAgAC',
    'AARuUgBuAFIAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
  ].join(''),
);

const SIZE = 100;
const STEP = 64;
const RANGES = [
  [0x20, 0xd7ff],
  [0xe000, 0xfffd],
  [0x1f000, 0x1fbff],
  [0x20000, 0x323af],
];
let behind;

/** The numbers of the characters that the loaded font of this name draws, as far as their width tells. */
export async function measuredCharacters(name) {
  behind ??= new FontFace('c1 every character', EVERY).load();
  document.fonts.add(await behind);
  // The browser takes some characters, such as emoji, from a font of the system whatever stands here, so the same is
  // measured without the font.
  const [withIt, without] = [`"${name}", `, ''].map((first) => {
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = `${SIZE}px ${first}"c1 every character"`;
    return (text) => pen.measureText(text).width;
  });
  const isIn = (from, count) => {
    const text = String.fromCodePoint(...Array.from({ length: count }, (_, n) => from + n));
    return Math.abs(withIt(text) - without(text)) > 0.01;
  };
  const found = [];
  for (const [first, last] of RANGES)
    for (let from = first; from <= last; from += STEP) {
      const count = Math.min(STEP, last - from + 1);
      if (!isIn(from, count)) continue;
      for (let c = from; c < from + count; c++) if (isIn(c, 1)) found.push(c);
    }
  return found;
}
