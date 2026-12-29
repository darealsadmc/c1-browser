// Which readings explain a value best, when several had the same content: "728x491" is the width and the height of the
// window, and not also the height of an element that happened to be as high.
const interfaceOf = (h) => h.name.split('.')[0];
const isAsItIs = (h) => h.how === 'as it is';
const length = (h) => h.text?.length ?? 0;
// The surest first, then what was not changed, then the longest, then the earliest.
const rank = (a, b) => b.sure - a.sure || isAsItIs(b) - isAsItIs(a) || length(b) - length(a) || a.from - b.from;

// Whether these texts together make up the value, up to a sign or one letter between them, as in 728x491.
function makesUp(value, texts) {
  let rest = value;
  for (const text of [...texts].sort((a, b) => b.length - a.length)) {
    if (!rest.includes(text)) return false;
    rest = rest.replace(text, ' ');
  }
  return !/\p{L}{2}|\p{N}/u.test(rest);
}

// holds: readings with the `text` that was found in the value. Gives { best, others }: what explains the value alone or
// together, and what is only equal to a part of it.
export function explained(value, holds) {
  const ranked = [...holds].sort(rank);
  const parts = [...new Set(ranked.map((h) => h.text).filter(Boolean))].filter((t) => t !== value);
  let best = ranked.slice(0, 1);
  if (parts.length > 1 && !ranked.some((h) => h.text === value) && makesUp(value, parts)) {
    // Among equal ones, those that belong together, such as two of Window.
    const known = (name) => new Set(ranked.filter((h) => interfaceOf(h) === name).map((h) => h.text)).size;
    const near = [...ranked].sort((a, b) => known(interfaceOf(b)) - known(interfaceOf(a)) || rank(a, b));
    best = parts.map((text) => near.find((h) => h.text === text));
    best.sort((a, b) => value.indexOf(a.text) - value.indexOf(b.text));
  }
  return { best, others: ranked.filter((h) => !best.includes(h)) };
}
