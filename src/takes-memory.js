// Whether code makes something as large as a value says, such as `new ArrayBuffer(x)`. With another input that can be
// 4 GB in one call: -1 is 4294967295 after `>>> 0`, so small inputs alone are no way out. Buffers lie outside of V8's
// heap, where nothing stops them, so such code is run with new inputs only where the test program has a limit for its
// memory. Repeated texts and arrays lie in the heap, which has an end, and one text has at most 2 ** 29 letters. For
// those, small inputs are enough.
//
// This looks at the text of the code. A maker that has another name there, or that only an unrecorded way calls, is
// not found.
const BUFFERS = String.raw`(?:Shared)?ArrayBuffer|(?:Big)?(?:Uint|Int|Float)\d+(?:Clamped)?Array|Memory`;
const IN_HEAP = String.raw`Array|(?<=\.)(?:repeat|padStart|padEnd)`;
const callsOf = (names) => new RegExp(String.raw`(?<![\w$])(${names})\s*\(`, 'g');
const KINDS = [
  { calls: callsOf(BUFFERS), isBuffer: true },
  { calls: callsOf(IN_HEAP), isBuffer: false },
];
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

/** { name, isBuffer } of what one of these codes makes as large as a value says, or null. A buffer is told first. */
export function takesMemory(...codes) {
  for (const { calls, isBuffer } of KINDS)
    for (const code of codes)
      for (const found of code.matchAll(calls)) if (isLarge(code, found)) return { name: found[1], isBuffer };
  return null;
}
