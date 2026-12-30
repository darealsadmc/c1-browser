// Which columns a table shows and how wide they are, remembered for each table on this computer.
const KEY = 'c1 columns';
export const LEAST = 24; // Pixels
const WIDEST = 1600;
const isWidth = (n) => Number.isFinite(n) && n >= LEAST && n <= WIDEST;
const names = (list) => (Array.isArray(list) ? list.filter((k) => typeof k === 'string') : []);
const SHARE = 90; // Pixels of a column that shares what is left, for each fr, in a table that scrolls sideways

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

const PADDING = 24; // Of a row, both sides
const GAP = 12;
export const tracksOf = (columns) => columns.map((c) => c.width ?? 'minmax(0, 1fr)').join(' ');
const trackOf = ({ width = 'minmax(0, 1fr)' }) => {
  const [, least = 0, most, unit] = /^(?:minmax\((\d+)(?:px)?, )?([\d.]+)(px|fr)\)?$/.exec(width) ?? ['', 0, 1, 'fr'];
  return { least: Number(least), most: Number(most), unit };
};
const isFixed = (track) => track.unit === 'px';
const around = (columns) => PADDING + GAP * (columns.length - 1);
/** How many pixels each column gets in a table of this width: what the browser works out from the same tracks. */
export function widthsOf(columns, room) {
  const tracks = columns.map(trackOf);
  const left = tracks.filter(isFixed).reduce((n, t) => n - t.most, room - around(columns));
  const shares = tracks.filter((t) => !isFixed(t)).reduce((n, t) => n + t.most, 0);
  return tracks.map((t) => (isFixed(t) ? t.most : Math.max(t.least, (left * t.most) / shares)));
}
/** The width at which every column can still be read. One with a width takes all of it before the others share. */
export const leastWidth = (columns) =>
  columns.map(trackOf).reduce((n, t) => n + (isFixed(t) ? t.most : Math.max(t.least, SHARE * t.most)), around(columns));
