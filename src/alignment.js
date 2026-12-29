// Lines up two lists that are mostly alike. First by what stands in both exactly once, which holds even when large
// parts are missing, then what is left between two such places by the shortest way from one list to the other.
const DIFFERENT = 1500; // Differences between two such places, beyond which the rest counts as replaced

// The longest run of pairs whose second numbers go up.
function rising(pairs) {
  const ends = []; // The last pair of the best run of each length
  const before = new Map();
  for (const pair of pairs) {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ends[middle][1] < pair[1]) low = middle + 1;
      else high = middle;
    }
    before.set(pair, ends[low - 1]);
    ends[low] = pair;
  }
  const out = [];
  for (let pair = ends.at(-1); pair; pair = before.get(pair)) out.push(pair);
  return out.reverse();
}

function onceIn(list, from, to) {
  const places = new Map();
  for (let i = from; i < to; i++) places.set(list[i], places.has(list[i]) ? -1 : i);
  return places;
}

// The way of E. Myers, "An O(ND) Difference Algorithm" (1986).
function shortest(a, b, [fromA, toA, fromB, toB], pairs) {
  const [n, m] = [toA - fromA, toB - fromB];
  const most = Math.min(n + m, DIFFERENT);
  const ends = new Int32Array(2 * most + 3);
  const steps = [];
  const middle = most + 1;
  for (let d = 0; d <= most; d++) {
    steps.push(ends.slice(middle - d - 1, middle + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const isDown = k === -d || (k !== d && ends[middle + k - 1] < ends[middle + k + 1]);
      let x = isDown ? ends[middle + k + 1] : ends[middle + k - 1] + 1;
      while (x < n && x - k < m && a[fromA + x] === b[fromB + x - k]) x++;
      ends[middle + k] = x;
      if (x >= n && x - k >= m) {
        walkBack(steps, d, k, [n, m], (i, j) => pairs.push([fromA + i, fromB + j]));
        return;
      }
    }
  }
}
function walkBack(steps, last, lastK, [n, m], tell) {
  let [x, y, k] = [n, m, lastK];
  const found = [];
  for (let d = last; d >= 0; d--) {
    const at = (key) => steps[d][key + d + 1] ?? 0;
    const isDown = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const before = isDown ? k + 1 : k - 1;
    const startX = d ? at(before) : 0;
    const startY = d ? startX - before : 0;
    const [turnX, turnY] = d ? (isDown ? [startX, startY + 1] : [startX + 1, startY]) : [0, 0];
    while (x > turnX && y > turnY) found.push([--x, --y]);
    [x, y, k] = [startX, startY, before];
  }
  for (const [i, j] of found.reverse()) tell(i, j);
}

function between(a, b, [fromA, toA, fromB, toB], pairs) {
  while (fromA < toA && fromB < toB && a[fromA] === b[fromB]) pairs.push([fromA++, fromB++]);
  const tail = [];
  while (fromA < toA && fromB < toB && a[toA - 1] === b[toB - 1]) tail.push([--toA, --toB]);
  if (fromA < toA && fromB < toB) {
    const inB = onceIn(b, fromB, toB);
    const once = [...onceIn(a, fromA, toA)].filter(([word, i]) => i >= 0 && inB.get(word) >= 0);
    const anchors = rising(once.map(([word, i]) => [i, inB.get(word)]));
    if (anchors.length) {
      let [i, j] = [fromA, fromB];
      for (const [x, y] of anchors) {
        between(a, b, [i, x, j, y], pairs);
        pairs.push([x, y]);
        [i, j] = [x + 1, y + 1];
      }
      between(a, b, [i, toA, j, toB], pairs);
    } else shortest(a, b, [fromA, toA, fromB, toB], pairs);
  }
  pairs.push(...tail.reverse());
}

// The pairs [place in a, place in b] of equal words, both going up.
export function align(a, b) {
  const pairs = [];
  between(a, b, [0, a.length, 0, b.length], pairs);
  return pairs;
}
