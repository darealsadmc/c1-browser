// Short words for the sources of each value that a little script hands out with out().
import assert from 'node:assert/strict';
import { run } from './hook.js';

// `r` and `q` are readings, `whole` is known entry by entry.
const START = `const r = Math.random(), q = Date.now(), whole = [r, q];
let outs = 0;
const out = (value) => Symbol.for(outs++ + ':' + value);\n`;
const LETTER = { 'Math.random': 'r', 'Date.now': 'q' };
const SIGN = { value: '', maybe: '?', choice: '*' };
const END = 'outs:';

/**
 * For each out() the letters of its readings, with ? where it only can be one and * where that chose it, and `-` when
 * it is said to have none. `follow` gives what src/taint.js and core/src/taint say of a trace.
 */
export async function shortly(code, follow) {
  // Behind all that the script left for later
  const end = `(async () => { for (let n = 0; n < 30; n++) await null; Symbol.for('${END}' + (outs + 0 * r)); })();`;
  const source = `${START}${code}\n${end}`;
  const { records } = (await run(source, true, undefined, ['--steps'])).recording;
  // As a recording has it: what a literal holds from the start is read in the text.
  const { handed, odd } = follow([...records, { ...records[0], kind: 'ScriptCompiled', fields: { source } }]);
  assert.equal(odd, 0);
  const said = new Map();
  let count = 0;
  for (const { pieces } of handed) {
    const text = pieces.map((piece) => piece.text).join('');
    if (text.startsWith(END)) count = Number(text.slice(END.length));
    const letters = pieces.flatMap((p) => [...p.from].map(([name, how]) => (LETTER[name] ?? name) + SIGN[how]));
    said.set(parseInt(text), [...new Set(letters)].sort().join(' '));
  }
  return Array.from({ length: count }, (_, n) => said.get(n) ?? '-').join(' | ');
}
