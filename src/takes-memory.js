// Whether code makes something as large as a value says, such as `new ArrayBuffer(x)`. With another input that can be
// 4 GB in one call. The V8 test program is refused that (engine/v8/limited.cc), and then nothing is learned from the
// trial: such code gets small inputs only.
//
// This looks at the text of the code. A maker that has another name there, or that only an unrecorded way calls, is
// not found.
const BUFFERS = String.raw`(?:Shared)?ArrayBuffer|(?:Big)?(?:Uint|Int|Float)\d+(?:Clamped)?Array|Memory`;
const IN_HEAP = String.raw`Array|(?<=\.)(?:repeat|padStart|padEnd)`;
const CALLS = new RegExp(String.raw`(?<![\w$])(${BUFFERS}|${IN_HEAP})\s*\(`, 'g');
const SMALL = /^(?:|\d{1,6}|0x[\da-f]{1,5}|[\w$.]+\.length)$/i;
const MOST = 2000; // Characters of an argument that are looked at

// The first argument of a call, and whether there are more. `at` is behind the opening bracket.
function argumentAt(code, at) {
  let depth = 0;
  for (let n = at; n < Math.min(code.length, at + MOST); n++) {
    const c = code[n];
    if ('([{'.includes(c)) depth++;
    else if (depth && ')]}'.includes(c)) depth--;
    else if (!depth && (c === ')' || c === ',')) return { text: code.slice(at, n).trim(), isOnly: c === ')' };
  }
  return { text: null, isOnly: true };
}

function isLarge(code, { 0: call, 1: name, index }) {
  const { text, isOnly } = argumentAt(code, index + call.length);
  if (name === 'Array' && !isOnly) return false; // These are its entries
  return text === null || !(SMALL.test(text) || text.startsWith('['));
}

/** Whether one of these codes makes something as large as a value says. */
export const takesMemory = (...codes) =>
  codes.some((code) => [...code.matchAll(CALLS)].some((found) => isLarge(code, found)));
