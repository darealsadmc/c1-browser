// Columns over time, without the drawing: how long one stands for, how many there are, and what is in each.
const [SECOND, MINUTE, HOUR] = [1000, 60_000, 3_600_000];
/** Lengths a person counts in, in milliseconds. */
export const LENGTHS = [
  ...[1, 2, 5, 10, 20, 50, 100, 200, 500],
  ...[1, 2, 5, 10, 30].map((n) => n * SECOND),
  ...[1, 2, 5, 10, 30].map((n) => n * MINUTE),
  ...[1, 2, 5, 10, 24].map((n) => n * HOUR),
];
const [FEWEST, MOST] = [40, 120];
const THIN = 6; // Pixels of a column with its gap

/** The first round length of which at most `most` cover this stretch. */
export const lengthFor = (long, most) =>
  LENGTHS.find((ms) => long / ms < most) ?? LENGTHS.at(-1) * Math.ceil((long + 1) / LENGTHS.at(-1) / most);

/**
 * { from, length, count } for a visit from `from` to `to`. `before` stays as long as the visit fits into it. One that
 * grew out of it gets room for twice its time, so nothing moves until that is used up as well.
 */
export function scaleFor({ from, to, width }, before) {
  const most = Math.max(FEWEST, Math.min(MOST, Math.floor(width / THIN)));
  const long = Math.max(0, to - from);
  const isSame = before?.from === from && before.most === most;
  if (isSame && long < before.length * before.count) return before;
  const room = isSame ? 2 * long : long;
  const length = lengthFor(room, most);
  return { from, length, most, count: Math.max(Math.floor(room / length) + 1, length === 1 ? FEWEST : 1) };
}

/** What is in the columns. A list that only grew at its end is not counted again from the start. */
export class Counts {
  #list;
  #scale;
  #name;
  #last;
  #n = 0;
  /** seriesOf(item) gives a place from 0 to `series`, or -1 for what does not count. */
  constructor(series, seriesOf, weightOf = () => 1) {
    Object.assign(this, { series, seriesOf, weightOf });
  }
  /**
   * `name` stands for what the list holds: then only what is new in a longer one is counted. Without a name its items
   * can change, and another list is counted whole. The same list is never counted twice.
   */
  of(list, scale, name) {
    if (list === this.#list && scale === this.#scale && list.length === this.#n) return this;
    const isSame = name !== undefined && name === this.#name && scale === this.#scale;
    if (!isSame || !this.#n || list[0] !== this.#list[0] || list[this.#n - 1] !== this.#last) {
      this.parts = new Float64Array(scale.count * this.series);
      this.totals = new Float64Array(scale.count);
      this.#n = 0;
    }
    for (let k = this.#n; k < list.length; k++) {
      const item = list[k];
      const at = this.seriesOf(item);
      if (at < 0) continue;
      const column = Math.max(0, Math.min(scale.count - 1, Math.floor((item.at - scale.from) / scale.length)));
      const weight = this.weightOf(item);
      this.parts[column * this.series + at] += weight;
      this.totals[column] += weight;
    }
    [this.#name, this.#scale, this.#n, this.#list, this.#last] = [name, scale, list.length, list, list.at(-1)];
    return this;
  }
}

/** The next round number that is not below `n`: an axis that seldom changes. */
export function roundUp(n) {
  const ten = 10 ** Math.floor(Math.log10(Math.max(1, n)));
  return [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].map((k) => Math.ceil(k * ten)).find((k) => k >= n);
}

/** The steps an axis of this width is marked in. */
export const ticksFor = (long, width) => lengthFor(long, Math.max(2, Math.floor(width / 70)));
/** A time since the page began, as exact as the step asks: "0.25 s", "12 s", "1:05", "2:00:00". */
export function timeSaid(ms, step) {
  if (ms < MINUTE) return `${(ms / SECOND).toFixed(Math.max(0, Math.ceil(-Math.log10(step / SECOND))))} s`;
  const two = (n) => String(Math.floor(n)).padStart(2, '0');
  const rest = `${two((ms % MINUTE) / SECOND)}${step < SECOND ? (ms % SECOND / SECOND).toFixed(1).slice(1) : ''}`; // prettier-ignore
  return ms < HOUR
    ? `${Math.floor(ms / MINUTE)}:${rest}`
    : `${Math.floor(ms / HOUR)}:${two((ms % HOUR) / MINUTE)}:${rest}`;
}
export const lengthSaid = (ms) =>
  ms < SECOND ? `${ms} ms` : ms < MINUTE ? `${ms / SECOND} s` : ms < HOUR ? `${ms / MINUTE} min` : `${ms / HOUR} h`;
