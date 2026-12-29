// What is still open in the formulas of an instruction although they predict every step: a read of the program that was
// not worked out, such as `op0[1]`, and an object that nothing names. A row with one of them cannot be read as code.
import { parts, text } from './formula.js';

const FROM_PROGRAM = new Set(['op', 'next', 'at']);
const key = (f) => JSON.stringify(f);

// `names` is what the decompiler calls things: Map JSON of a formula -> { name }.
export function openParts(formulas, names) {
  const open = new Map();
  // Gives back whether the formula is a read of the program or a cell in one, so that the whole of `op0[1]` is named.
  const see = (f) => {
    if (FROM_PROGRAM.has(f[0])) return true;
    if (f[0] === 'object') {
      if (!names.has(key(f))) open.set(f[1], f);
      return false;
    }
    const read = parts(f).filter(see);
    if (f[0] === 'cell' && read.includes(f[1])) return true;
    for (const r of read) open.set(text(r), r);
    return false;
  };
  for (const f of formulas) if (see(f)) open.set(text(f), f);
  return [...open.keys()];
}
