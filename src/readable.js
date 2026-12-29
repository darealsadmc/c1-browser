// Turns packed code into code a person can read. Nothing in it is changed but the layout.
import * as babel from 'prettier/plugins/babel';
import * as estree from 'prettier/plugins/estree';
import { format } from 'prettier/standalone';
import { fileFor } from './scopes.js';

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
    const framed = `${before}${code}\n${after}`;
    // Without a name it takes what both would refuse, such as a part of a script.
    for (const filepath of [fileFor(framed), undefined])
      try {
        const text = (await format(framed, { ...OPTIONS, filepath })).trim();
        return { code: text, readable: true, ...(before && { framed: true }) };
      } catch {}
  }
  return { code, readable: false };
}
