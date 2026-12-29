// Whether a page asked for something before it sent a request in one run and after it in the other. Requests are lined
// up by themselves, apart from the calls of the page, so this is looked at afterwards. It matters: what was read after
// a request cannot be in it.

const NAMED = 5; // Calls that a row names
const threadOf = (mark) => mark && `${mark[0]}:${mark[1]}`;
const isBefore = (item, asked) => item.mark[2] < asked[2];

// How many of the pairs lie whole before the request on one side. They are in the order in which they came.
function placeOf(pairs, side, asked) {
  let [low, high] = [0, pairs.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isBefore(pairs[middle][side].items.at(-1), asked)) low = middle + 1;
    else high = middle;
  }
  return low;
}
// Where the request came among these calls: "after A, B; after 1 of 3 calls of C; before D". The loop in the middle is
// one of which only a part was before it.
function say(steps, asked) {
  const parts = Map.groupBy(steps, ({ items }) => {
    const before = items.filter((item) => isBefore(item, asked)).length;
    if (before === items.length) return 'after';
    return before ? `after ${before} of ${items.length} calls of` : 'before';
  });
  return [...parts]
    .map(([word, list]) => {
      const names = [...new Set(list.map(({ item }) => item.name))];
      const rest = names.length > NAMED ? ` and ${names.length - NAMED} more` : '';
      return `${word} ${names.slice(0, NAMED).join(', ')}${rest}`;
    })
    .join('; ');
}

/**
 * For two requests that are lined up: { order: [in a, in b], isSure }, or undefined when no call is on the other side
 * of the request. `pairs` are the calls of their thread that are lined up, [[step in a, step in b]]. `isSure`: one of
 * these calls was made by the same piece of work as the request, in both runs. Else a timer or an answer that came
 * sooner can be the reason.
 */
export function orderApart(a, b, pairs) {
  const [x, y] = [a.item.asked, b.item.asked];
  const [p, q] = [placeOf(pairs, 0, x), placeOf(pairs, 1, y)];
  // Also the one in whose middle the request can have come. A loop that ran more often is told by itself.
  const near = pairs.slice(Math.min(p, q), Math.max(p, q) + 1);
  const moved = near.filter(([s, t]) => say([s], x) !== say([t], y) && s.items.length === t.items.length);
  if (!moved.length) return undefined;
  // Two loops can run in turns, so of a step only the calls count that are of the same task as the request.
  const isOfBoth = ([s, t]) => {
    const own = [
      s.items.filter((item) => item.task === a.item.task),
      t.items.filter((item) => item.task === b.item.task),
    ];
    const before = [own[0].filter((item) => isBefore(item, x)), own[1].filter((item) => isBefore(item, y))];
    return own[0].length === own[1].length && before[0].length !== before[1].length;
  };
  return {
    order: [say(moved.map(([s]) => s), x), say(moved.map(([, t]) => t), y)], // prettier-ignore
    isSure: moved.some(isOfBoth),
  };
}

/** Thread -> name of the lane that has its calls. */
export function laneNames(lanes) {
  const names = new Map();
  for (const [name, steps] of lanes) {
    const [first] = steps;
    if (first?.item.mark && first.item.kind !== 'send') names.set(threadOf(first.item.mark), name);
  }
  return names;
}
/** The lane in whose thread a request was asked for, if the recording says so. */
export const askedIn = (names, { item }) => names.get(threadOf(item.asked));
