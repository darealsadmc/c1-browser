// Which functions of one recording are those of another one. V8 numbers functions by the order it meets them, so the
// numbers differ from run to run. Functions are the same when their bytecode is; several with equal bytecode are told
// apart by how far they stand from the others in the text of the script.

// A function made inside this one is named by where it stands in the script, which moves with the text before it. JSON
// has one word for NaN, Infinity and null.
const constantsOf = ({ constants, start }, inside = (at) => at - start) =>
  constants.map((c) => {
    if (typeof c === 'number') return [Object.is(c, -0) ? '-0' : String(c)];
    return c && typeof c === 'object' && 'function' in c ? { function: inside(c.function) } : c;
  });
export const contentOf = (code) =>
  JSON.stringify([code.params, code.end - code.start, [...code.at.values()], constantsOf(code)]);
// What a function does, without how long its text is: one that is made anew under a longer name, a100 after a99, is the
// same. `find` gives the function that begins at a place of the script; one that never ran has no bytecode, and there
// its place has to do.
export const workOf = (code, find) => {
  const inside = (at) => {
    const inner = find(code.script, at);
    return inner && inner !== code ? workOf(inner, find) : at - code.start;
  };
  return JSON.stringify([code.params, [...code.at.values()], constantsOf(code, inside)]);
};
const bytecodeOf = (code) => JSON.stringify([code.params, [...code.at.values()]]);
// Small numbers of the input stand in the bytecode itself. A short function could look like another one without them.
const namesOf = (code) => (code.at.size < 30 ? null : JSON.stringify([...code.at.values()].map((i) => i.name)));

function groupsBy(codes, key) {
  const groups = new Map();
  for (const code of codes) {
    const k = key(code);
    if (k === null) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(code);
  }
  return groups;
}
function mostOften(list) {
  const counts = new Map();
  for (const x of list) counts.set(x, (counts.get(x) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

// `codes` and `known` are lists of the functions of two recordings, see codesOf(). Gives Map code -> the known code
// it is.
export function pairCodes(codes, known) {
  const pairs = new Map();
  const taken = new Set();
  const pair = (a, b) => {
    pairs.set(a, b);
    taken.add(b);
  };
  const moved = () => mostOften([...pairs].map(([a, b]) => a.start - b.start)) ?? 0;
  // First by everything, then without the constants, where a script may hold its input.
  for (const key of [contentOf, bytecodeOf, namesOf]) {
    const left = groupsBy(codes.filter((c) => !pairs.has(c)), key); // prettier-ignore
    const right = groupsBy(known.filter((c) => !taken.has(c)), key); // prettier-ignore
    for (const [content, those] of left) {
      const others = right.get(content) ?? [];
      if (those.length === 1 && others.length === 1) pair(those[0], others[0]);
    }
    const shift = moved();
    for (const [content, those] of left) {
      for (const a of those) {
        const b = right.get(content)?.find((o) => !taken.has(o) && a.start - o.start === shift);
        if (b && !pairs.has(a)) pair(a, b);
      }
    }
  }
  return pairs;
}

// Gives the functions of a recording the numbers they have in another one. Those that are not in there get new ones.
export function numberLike(codes, known) {
  const pairs = pairCodes([...codes.values()], [...known.values()]);
  let next = Math.max(0, ...[...known.values()].map((c) => c.number));
  for (const code of codes.values()) code.number = pairs.get(code)?.number ?? ++next;
  return codes;
}

// Gives functions that do the same and were made from a text more than once, so that they stand in different scripts,
// the number of the first of them. A variable of one is then the same variable in all. Functions with a loop keep their
// numbers, and so does `but`: the place of a dispatcher is known by the number.
export function joinCopies(codes, but) {
  const all = [...codes.values()];
  const places = new Map(all.map((code) => [`${code.script}:${code.start}`, code]));
  const find = (script, at) => places.get(`${script}:${at}`);
  const small = all.filter((code) => !code.heads.size && code.number !== but);
  const roughly = groupsBy(small, (code) => `${code.params} ${code.at.size} ${code.constants.length}`);
  for (const those of roughly.values()) {
    if (new Set(those.map((code) => code.script)).size < 2) continue;
    for (const same of groupsBy(those, (code) => workOf(code, find)).values()) {
      const [first, ...others] = same;
      for (const code of others) if (code.script !== first.script) code.number = first.number;
    }
  }
}
