// What src/decompile.js does with src/flow.js, for programs of test/flow-programs.js.
import { pushes, reachable } from '../src/decompile.js';
import { gatherArguments, gatherChoices, join, Places, shorten } from '../src/flow.js';
import { num, text } from '../src/formula.js';
import { joinLetters } from '../src/letters-together.js';
import { carryNumbers, reached, runLoops } from '../src/carried-numbers.js';
import { about, OWN, programOf, SHARED } from './flow-programs.js';

export function* cases(seed, count) {
  for (let n = 0; n < count; n++) yield { seed: seed * 100_000 + n, program: programOf(seed * 100_000 + n) };
}
/** The program with its blocks joined, and what is known about its places */
export function startOf(program, showsSame) {
  const places = new Places(new Set(OWN.map((f) => JSON.stringify(f))), new Set(SHARED), showsSame);
  const { functions, entry } = program;
  places.see([...functions.values()].flat().flatMap((b) => b.body));
  for (const [id, blocks] of functions) functions.set(id, join(blocks, id === 'main' ? entry : id));
  return { ...program, places };
}
/** Once, without gathering anything */
export const shorter = ({ functions, places, entry }) => shorten(functions, places, entry);
export function shortest(program) {
  const { functions, places, entry } = program;
  let live = shorter(program);
  for (let isChanged = true; isChanged;) {
    isChanged = [...functions.values()].map((blocks) => gatherArguments(blocks, places)).includes(true);
    for (const [id, blocks] of functions) {
      const from = id === 'main' ? entry : id;
      if (!gatherChoices(blocks, from)) continue;
      functions.set(id, join(reachable(new Map(blocks.map((b) => [b.id, b])), from), from));
      isChanged = true;
    }
    if (isChanged) live = shorter(program);
  }
  return { places, live };
}
// What two variables hold when a program begins, as test/flow-programs.js sets them
const BEGINNING = new Map([['r2', 2], ['t1', 4]].map(([name, n]) => [JSON.stringify(['var', name]), num(n)])); // prettier-ignore
const inAll = ({ functions, entry }, change) => {
  for (const [id, blocks] of functions) {
    const from = id === 'main' ? entry : id;
    if (change(blocks, from, id === 'main')) functions.set(id, join(reached(blocks, from), from));
  }
};
/** Numbers that every way into a block brings are written into it. */
export const carried = (program, places) =>
  inAll(program, (blocks, from, isMain) => carryNumbers(blocks, from, places, about, isMain ? BEGINNING : undefined));
// Texts that became code in some recording. A list of these letters that nobody reads is written as the text.
export const EVALUATED = ['q', 'qz', 'zq', 'qqz'];
/** Texts that are built letter by letter are written as one. Gives which places have to be right at the beginning. */
export function joined(program, places, live) {
  const shorten = () => shortest({ ...program, places }).live;
  return joinLetters(program.functions, places, { live, evaluated: new Set(EVALUATED), pushes, shorten });
}
/** Loops inside of one instruction are run. */
export const withoutLoops = (program, places) => inAll(program, (blocks) => runLoops(blocks, places));
/** For a person to read */
export function writtenAs({ functions }) {
  const t = (f) => (f[0] === 'run' ? `${f[1]}()` : f[0] === 'unused' ? '_' : text(f));
  const end = (e) => e.test ? `if (${t(e.test)}) { ${end(e.yes)} } else { ${end(e.no)} }` : e.returns ? `return ${t(e.returns)}` : e.back ? 'back' : `go ${e.go}`; // prettier-ignore
  const line = (s) => `  ${s.flag ? `${t(s.flag)}: ` : ''}${t(s.to)} = ${t(s.f)}${s.wild ? ' // wild' : ''}`;
  return [...functions].map(([id, blocks]) => `${id} {\n${blocks.map((b) => [`${b.id}:`, ...b.body.map(line), `  ${end(b.end)}`].join('\n')).join('\n')}\n}`).join('\n'); // prettier-ignore
}
