// The one table of this page. Rows have a fixed height and only those in sight exist, so a hundred thousand scroll as
// easily as ten.
import { columnMenu, grip } from './column-menu.js';
import { leastWidth, tracksOf, widthsOf } from './columns.js';
import { el } from './format.js';
import { fillRows } from './rows-in-sight.js';
import { ShortNames } from './short-names.js';

export const ROW = 24; // Also in style.css
const BESIDE = 16; // The scroll bar of the view
const text = (column, row) => String((column.text ?? column.value)(row) ?? '');

// columns: { key, title, width: a CSS track, value(row) to sort by, text(row) to show and copy, cell(row) instead of
// text, head() instead of the title, num, soft,
//            apart(row): the whole name, which in a narrow view is cut in the middle, so that two rows never look the
//            same; cell(row, name) gets it, from: the least width of the view that has room for it, extra: only there
//            when somebody switched it on }
// Click a head to sort: first down for numbers and up for text, then the other way, then as it came.
function sorted(rows, columns, sort) {
  const column = columns.find((c) => c.key === sort?.[0]);
  if (!column) return rows;
  const way = sort[1] ? -1 : 1;
  const compare = (a, b) => {
    const [x, y] = [column.value(a) ?? null, column.value(b) ?? null];
    if (x === null || y === null) return (x === null) - (y === null); // Nothing always comes last.
    return way * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)));
  };
  return rows.toSorted(compare);
}
function turn([key, down] = [], column) {
  const first = !!column.num;
  if (key !== column.key) return [column.key, first];
  return down === first ? [key, !first] : undefined;
}

export const tsv = ({ columns, rows }) =>
  [columns.map((c) => c.title), ...rows.map((r) => columns.map((c) => text(c, r).replaceAll(/[\t\r\n]+/g, ' ')))]
    .map((line) => line.join('\t'))
    .join('\n');

const NAMES = [
  'data-id',
  'data-script',
  'data-url',
  'data-api',
  'data-function',
  'data-row',
  'data-stack',
  'data-query',
  'data-code',
  'data-run',
  'data-kept',
  'data-nav',
];
const shorts = new Map(); // table and column -> its names
let letterWidth = 0;
function lettersIn(width) {
  if (!letterWidth) {
    const probe = el('span', { class: 'mono' }, 'm'.repeat(100));
    document.body.append(probe);
    letterWidth = probe.getBoundingClientRect().width / 100 || 6.5;
    probe.remove();
  }
  return Math.floor(width / letterWidth);
}
// Gives cut(column, row, text): the name of a row as it fits.
function cutter(room, table, columns) {
  // A pane that scrolls has its bar inside.
  const letters = new Map(widthsOf(columns, room - BESIDE).map((width, k) => [columns[k].key, lettersIn(width)]));
  return (c, row, words) => {
    const whole = c.apart?.(row);
    if (whole === undefined) return words;
    const key = `${table} ${c.key}`;
    if (!shorts.has(key)) shorts.set(key, new ShortNames());
    return shorts.get(key).of(whole, letters.get(c.key));
  };
}

// room: the width of the list, where it is not that of the view.
// `fixed` rows have an order that is part of what they say, so nobody can sort them.
export function grid(
  app,
  name,
  { columns, rows, attributes, most = Infinity, sort: first, fixed, empty = 'No rows', room = app.room },
) {
  const sort = !fixed && name in app.state.sort ? app.state.sort[name] : first;
  const list = sorted(rows, columns, sort).slice(0, most);
  const shown = app.columns.shown(name, columns, app.room);
  const tracks = tracksOf(shown);
  // More columns than there is room for: the table scrolls sideways.
  const least = app.columns.isChanged(name) || shown.some((c) => c.isMade) ? leastWidth(shown) : 0;
  const cut = cutter(Math.max(room, least + BESIDE), name, shown);
  const line = (props, ...cells) => {
    const node = el('div', { role: 'row', ...props }, ...cells);
    node.style.gridTemplateColumns = tracks;
    return node;
  };
  const menu = (e) => {
    e.preventDefault();
    columnMenu(app, name, columns, { x: e.clientX, y: e.clientY });
  };
  const head = line(
    { class: 'head', oncontextmenu: menu },
    ...shown.map((c, k) =>
      el(
        'button',
        {
          type: 'button',
          role: 'columnheader',
          class: c.num && 'num',
          title: c.about ?? c.title,
          'aria-sort': sort?.[0] === c.key ? (sort[1] ? 'descending' : 'ascending') : undefined,
          onclick: !fixed && (() => app.set({ sort: { ...app.state.sort, [name]: turn(sort, c) } })),
        },
        c.head?.() ?? el('span', {}, c.title),
        grip(app, name, shown, k),
      ),
    ),
  );
  const cell = (c, row) => {
    const words = text(c, row);
    const short = cut(c, row, words);
    const whole = c.apart?.(row) ?? words;
    return el(
      'span',
      {
        role: 'cell',
        class: [c.num && 'num', c.soft && 'soft', c.bad?.(row) && 'bad'].filter(Boolean).join(' ') || undefined,
        title: whole.length > 12 ? whole.slice(0, 2000) : undefined,
      },
      c.cell ? c.cell(row, short) : short.slice(0, 400).replace(/[\t\r\n]/g, ' '),
    );
  };
  const box = el('div', { class: 'rows', 'data-own': true, 'data-grid': name });
  box.style.height = `${Math.max(1, list.length) * ROW}px`;
  const narrowed = app.narrowed?.();
  const none = narrowed ? `${empty} (${narrowed})` : empty;
  const fill = (live, scroller) => {
    const above = scroller.getBoundingClientRect().top - live.getBoundingClientRect().top;
    const from = Math.max(0, Math.floor(above / ROW) - 6);
    const to = Math.min(list.length, from + Math.ceil(scroller.clientHeight / ROW) + 14);
    const make = (n) => {
      const row = list[n];
      const { chosen, ...more } = attributes?.(row) ?? {};
      const node = line(
        { class: 'row', 'aria-selected': chosen ? 'true' : undefined, ...more },
        ...shown.map((c) => cell(c, row)),
      );
      node.style.top = `${n * ROW}px`;
      return node;
    };
    // Marks and what else changes about a row is no part of its name.
    const nameOf = (row) =>
      row.id ??
      row.i?.id ??
      (Object.entries(attributes?.(row) ?? {})
        .filter(([key, value]) => value !== undefined && NAMES.includes(key))
        .join() ||
        undefined);
    const textsOf = (n) => shown.map((c) => text(c, list[n]));
    if (list.length)
      fillRows(live, {
        list,
        count: list.length,
        from: Math.min(from, to),
        to,
        make,
        textsOf,
        partsOf: (row) => [...row.children],
        nameOf,
        isStill: true,
      });
    else
      fillRows(live, {
        list,
        count: 0,
        from: 0,
        to: 1,
        make: () => el('div', { class: 'none soft' }, none),
        textsOf: () => [none],
        partsOf: (row) => [row],
      });
  };
  app.grids.set(name, {
    fill,
    columns: app.columns.wanted(name, columns),
    every: columns,
    rows: list,
    attributes,
    height: box.style.height,
  });
  const whole = el('div', { class: 'grid', role: 'table', 'data-key': `grid ${name}` }, head, box);
  if (least) whole.style.minWidth = `${least}px`;
  return whole;
}

// A share of the largest, behind the number it belongs to.
export const barred = (kind, share, words) =>
  el(
    'span',
    { class: 'barred', 'data-kind': kind },
    share > 0 && el('i', { width: `${share * 100}%` }),
    el('b', {}, words),
  );
