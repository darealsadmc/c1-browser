// Reads back what test/told-programs.js writes and c1-compare answers, so that a program can run after the core
// worked on it.
import { num } from '../src/formula.js';

const SPECIAL = { '-0': -0, NaN, Infinity, '-Infinity': -Infinity };
const valueOf = (v) => {
  if (v === null || typeof v !== 'object') return v;
  if ('u' in v) return undefined;
  return 'b' in v ? BigInt(v.b) : SPECIAL[v.n];
};
/** The formula that told() of test/told-programs.js was given. What is only assumed is marked behind a constant. */
export function read(f) {
  if (!Array.isArray(f)) return valueOf(f);
  return f[0] === 'num' ? num(valueOf(f[1])) : f.map(read);
}
const within = (one, names) => ({
  ...one,
  ...Object.fromEntries(names.filter((name) => one[name]).map((name) => [name, read(one[name])])),
});
const readEnd = (end) =>
  end.test ? { ...end, test: read(end.test), yes: readEnd(end.yes), no: readEnd(end.no) } : within(end, ['returns']);
export const readStatement = (s) => within(s, ['to', 'f', 'flag', 'push']);
export const readBlocks = (blocks) =>
  blocks.map((b) => ({ ...b, body: b.body.map(readStatement), end: readEnd(b.end) }));
/** Nested code, as src/structure.js makes it */
export const readCode = (list) =>
  list.map((one) => {
    const { plain, test, loop, block, cases } = one;
    if (plain) return { plain: readStatement(plain) };
    if (test) return { ...one, test: read(test), yes: readCode(one.yes), no: readCode(one.no) };
    if (block) return { ...one, block: readCode(block) };
    if (cases) return { ...one, cases: cases.map(({ id, list }) => ({ id, list: readCode(list) })) };
    return within(loop ? { ...one, loop: readCode(loop) } : one, ['while', 'until', 'returns']);
  });
