// Which columns a table shows and how wide they are, remembered for each table on this computer.
const KEY = 'c1 columns';
export const LEAST = 24; // Pixels
const WIDEST = 1600;
const isWidth = (n) => Number.isFinite(n) && n >= LEAST && n <= WIDEST;
const names = (list) => (Array.isArray(list) ? list.filter((k) => typeof k === 'string') : []);
// Tracks without a width in pixels share what is left, but do not get smaller than this in a table that scrolls
// sideways.
const pixels = (track) => Number(/^(\d+(?:\.\d+)?)px$/.exec(track ?? '')?.[1] ?? 90);

export class Columns {
  #store;
  #all = {}; // table -> { on: [key], off: [key], width: { key: pixels } }
  constructor(store) {
    this.#store = store;
    try {
      for (const [table, { on, off, width }] of Object.entries(JSON.parse(store.getItem(KEY)) ?? {})) {
        const widths = Object.entries(width ?? {}).filter(([, n]) => isWidth(n));
        this.#all[table] = { on: names(on), off: names(off), width: Object.fromEntries(widths) };
      }
    } catch {
      this.#all = {}; // Written by another version, or by nobody
    }
  }
  #of(table) {
    return this.#all[table] ?? { on: [], off: [], width: {} };
  }
  #put(table, choice) {
    this.#all[table] = choice;
    const isEmpty = !choice.on.length && !choice.off.length && !Object.keys(choice.width).length;
    if (isEmpty) delete this.#all[table];
    this.#store.setItem(KEY, JSON.stringify(this.#all));
  }

  // Columns somebody wants, whether there is room for them or not. `extra` ones are only there when asked for.
  wanted(table, columns) {
    const { on, off } = this.#of(table);
    return columns.filter((c) => (c.extra ? on.includes(c.key) : !off.includes(c.key)));
  }
  // Those to draw in a view of this width: one that was switched on stays when it gets narrow.
  shown(table, columns, room) {
    const { on, width } = this.#of(table);
    return this.wanted(table, columns)
      .filter((c) => !c.from || room >= c.from || on.includes(c.key))
      .map((c) => (width[c.key] ? { ...c, width: `${width[c.key]}px` } : c));
  }
  toggle(table, column, isShown) {
    const { on, off, width } = this.#of(table);
    const without = (list) => list.filter((k) => k !== column.key);
    if (isShown)
      this.#put(table, { on: without(on), off: column.extra ? without(off) : [...without(off), column.key], width });
    else this.#put(table, { on: [...without(on), column.key], off: without(off), width });
  }
  resize(table, key, pixelsWide) {
    const { [key]: _, ...others } = this.#of(table).width;
    const width =
      pixelsWide === undefined
        ? others
        : { ...others, [key]: Math.round(Math.max(LEAST, Math.min(WIDEST, pixelsWide))) };
    this.#put(table, { ...this.#of(table), width });
  }
  reset(table) {
    this.#put(table, { on: [], off: [], width: {} });
  }
  isChanged(table) {
    return table in this.#all;
  }
}

export const tracksOf = (columns) => columns.map((c) => c.width ?? 'minmax(0, 1fr)').join(' ');
export const leastWidth = (columns) => columns.reduce((n, c) => n + pixels(c.width) + 10, 16);
