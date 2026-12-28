// Turns packed code into code a person can read. Nothing in it is changed but the layout.
import * as babel from 'prettier/plugins/babel';
import * as estree from 'prettier/plugins/estree';
import { format } from 'prettier/standalone';

const OPTIONS = { parser: 'babel', plugins: [babel, estree], printWidth: 110, singleQuote: true };
const LARGEST = 400_000; // Characters. More would take a long time.

// A piece of a script is rarely a program of its own: a method, or a function without a name.
const FRAMES = [
  ['', ''],
  ['(', ')'],
  ['({', '})'],
  ['(class {', '})'],
  ['(async function* () {', '})'],
];
export async function readable(code) {
  if (code.length > LARGEST) return { code, readable: false };
  for (const [before, after] of FRAMES) {
    try {
      const text = (await format(`${before}${code}\n${after}`, OPTIONS)).trim();
      return { code: text, readable: true, ...(before && { framed: true }) };
    } catch {}
  }
  return { code, readable: false };
}
