// A page that polls sets the same timer again and again, so its chain of causes is one round many times over. Here the
// rounds are put together, so that what began them still has room.

const LONGEST = 8; // Records in one round
const FEWEST = 3; // Rounds; two in full are as short as one and a line about it
const DELAY = /, first for \d+ ms$/;

/** How a line about rounds that are left out reads. */
export const REPEATED = String.raw`the last \d+ steps?, \d+ more times(?:, with other times to wait)?`;

const place = ({ url, line, column, fn } = {}) => [url, line, column, fn];
const lineOf = (s, what) => [what, s.gap, place(s.who)];

/** Gives equal steps as one object { steps, likes }, `likes` being the same number apart from times to wait. */
export class KnownSteps {
  #known = new Map();
  #likes = new Map();
  of(steps) {
    const key = JSON.stringify(steps.map((s) => lineOf(s, s.what)));
    const known = this.#known.get(key);
    if (known) return known;
    const like = JSON.stringify(steps.map((s) => lineOf(s, s.what?.replace(DELAY, ''))));
    if (!this.#likes.has(like)) this.#likes.set(like, this.#likes.size);
    const made = { steps, likes: this.#likes.get(like) };
    this.#known.set(key, made);
    return made;
  }
}

function roundsOf(records, from, length) {
  let end = from + length;
  while (end < records.length && records[end].likes === records[end - length].likes) end++;
  return Math.floor((end - from) / length);
}
function roundAt(records, from) {
  for (let length = 1; length <= LONGEST; length++) {
    const rounds = roundsOf(records, from, length);
    if (rounds >= FEWEST) return { length, rounds };
  }
  return null;
}

/** `records` are the steps of each record of a chain, from KnownSteps. Gives up to `most` steps in one list. */
export function withoutRounds(records, most = Infinity) {
  const out = [];
  for (let at = 0; at < records.length && out.length < most;) {
    const round = roundAt(records, at);
    if (!round) {
      out.push(...records[at++].steps);
      continue;
    }
    const { length, rounds } = round;
    const all = records.slice(at, at + length * rounds);
    const first = all.slice(0, length).flatMap((r) => r.steps);
    const isOther = all.some((r, i) => r !== all[i % length]);
    const count = first.length === 1 ? '1 step' : `${first.length} steps`;
    out.push(...first);
    out.push({ what: `the last ${count}, ${rounds - 1} more times${isOther ? ', with other times to wait' : ''}` });
    at += length * rounds;
  }
  return out;
}
