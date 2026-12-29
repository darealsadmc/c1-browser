// An end for a decompiled program that is run to be checked. It is counted in rounds of its loops and not on the
// clock, so a computer that is busy with other things does not change the answer.
const LOOP = /^\s*(?:\w+: )?(?:while \(.*\) \{|do \{|for \(.*\) \{)$/;

/** What such a program says when it reached the end. */
export const TURNS = 'went round more often than';

/** `code` as src/decompile.js writes it, which stops after `most` rounds of all its loops together. */
export function withTurns(code, most) {
  const lines = code.split('\n').map((l) => (LOOP.test(l) ? `${l} $turn();` : l));
  const why = `${TURNS} ${most} times`;
  return `let $turns = 0;
function $turn() { if (++$turns > ${most}) throw new Error('${why}'); }
${lines.join('\n')}`;
}
