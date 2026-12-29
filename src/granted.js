// What the program of a VM takes for granted, as rows of a table. An interpreter makes the same check for each of its
// registers, so conditions that are equal but for the names in them are one row.
export const EACH_TIME = ': so it was each time';

// Texts, and names with a number: r3, mem2, or the place in [3]. A method such as log2 is another thing in each case.
const NAMED = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?<![\w$.])[A-Za-z_$]+\d+(?![\w$(])|\[\d+\]/g;
const isText = (found) => /^["']/.test(found);

function split(condition) {
  const names = [];
  const form = condition.replace(NAMED, (found) => {
    if (isText(found)) return found;
    names.push(found.replace(/[[\]]/g, ''));
    return found.replace(/\d+/, '#');
  });
  return { form, names: names.join(' ') };
}

/**
 * rests: the conditions, as decompile.js words them. leftOut: [{ text, pcs }]. rows: the listing, for how often it ran.
 * Gives [{ text, alike, names, pcs, seen }]: the first of the equal conditions and how many they are, the names that
 * stand in them if there are several, the addresses, and how many steps were there. No address is known for what is no
 * check of the interpreter.
 */
export function grantedRows(rests, leftOut, rows) {
  const addresses = new Map(leftOut.map(({ text, pcs }) => [text, pcs]));
  const steps = new Map();
  for (const { pc, count } of rows) steps.set(pc, (steps.get(pc) ?? 0) + count);
  const conditions = rests.map((rest) => (rest.endsWith(EACH_TIME) ? rest.slice(0, -EACH_TIME.length) : rest));
  const kinds = Map.groupBy(
    conditions.map((text) => ({ text, ...split(text) })),
    ({ form }) => form,
  );
  return [...kinds.values()].map((equal) => {
    const pcs = [...new Set(equal.flatMap(({ text }) => addresses.get(text) ?? []))].sort((a, b) => a - b);
    return {
      text: equal[0].text,
      alike: equal.length,
      names: equal.length > 1 ? equal.map(({ names }) => names) : [],
      pcs,
      seen: pcs.length ? pcs.reduce((sum, pc) => sum + (steps.get(pc) ?? 0), 0) : undefined,
    };
  });
}
