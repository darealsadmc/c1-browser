// The sources of a page as one list beside the view: what a person pinned, the hosts with the files they sent, and the
// scripts with the functions that led to recorded events. A press on a host leaves only what belongs to it.
import { count, el, fnOf, plural } from './format.js';
import { fileRows } from './file-tree.js';
import { grid } from './grid.js';
import { scriptRows } from './navigator.js';
import { termFor } from './pins.js';
import { nameOf } from './source-bar.js';

const INDENT = 10;

/** What a row stands for, as the filter and the pins name it. Folders, files and code without an address are none. */
export function sourceOf(r) {
  if (r.type === 'pin') return r.source;
  if (r.type === 'host') return { kind: 'host', value: r.name };
  if (r.type === 'script' && r.url) return { kind: 'script', value: r.url };
  if (r.type === 'function' && r.url && r.who.fn) return { kind: 'function', value: `${r.who.fn} ${r.url}` };
  return undefined;
}

/**
 * The rows in sight, a line with a number above each part. A part is open until `turned` has it, and what is in it
 * closed until then. With `find` only what fits is left, and no part without anything.
 */
export function sourceRows({ pinned, hosts, scripts, turned = new Set(), find = '' }) {
  const wanted = find.toLowerCase();
  const pins = pinned.map((source) => ({ type: 'pin', key: termFor(source), name: nameOf(source), source }));
  const parts = [
    ['Pinned', pins.filter((r) => r.key.toLowerCase().includes(wanted)), 'pin'],
    ['Hosts', fileRows(hosts, { turned, find }), 'host'],
    ['Scripts', scriptRows(scripts, { turned, find }), 'script'],
  ];
  return parts.flatMap(([name, rows, type]) => {
    if (!rows.length) return [];
    const key = `#${name}`;
    const isOpen = !!find || !turned.has(key);
    const n = rows.reduce((sum, r) => sum + (r.type === type), 0);
    return [{ type: 'part', key, name, n, isOpen, inside: n, depth: 0 }, ...(isOpen ? rows : [])];
  });
}

const soft = (words) => words && el('span', { class: 'soft' }, `  ${words}`);
const DRAW = {
  part: (r) => [el('b', {}, r.name), soft(count(r.n))],
  pin: (r) => [r.name],
  host: (r) => [r.name],
  folder: (r) => [r.name],
  file: (r) => [el('span', { class: r.isBad ? 'bad' : undefined }, r.name)],
  script: (r) => [r.name[0], soft([r.copies > 1 && `×${count(r.copies)}`, r.home].filter(Boolean).join('  '))],
  function: (r) => [fnOf(r.who), soft(`${r.who.line}:${r.who.column}`)],
};
const ABOUT = {
  part: (r) => r.name,
  pin: (r) => `Only this ${r.source.kind}: ${r.source.value}`,
  host: (r) => `Only this host: ${r.name}\n${plural(r.n, 'request')}`,
  folder: (r) => `${r.key}\n${plural(r.n, 'request')}`,
  file: (r) => `${r.key}\n${[r.kind, plural(r.n, 'request')].filter(Boolean).join('  ')}`,
  script: (r) => `${r.id} ${r.name.join('  ')}\n${plural(r.events, 'event')}`,
  function: (r) => `${fnOf(r.who)} ${r.who.line}:${r.who.column}\n${plural(r.events, 'event')}`,
};

/**
 * chosen: { source: the one that is the filter, script, function: where the function in sight begins, id: the event }.
 * turn(key) opens and closes a row, unpin(source) takes a pin away.
 */
export function sourceList(app, { rows, chosen, turn, unpin }) {
  const line = (r) => {
    const box = el('span', { class: 'node', title: ABOUT[r.type](r) });
    box.style.paddingLeft = `${(r.depth ?? 0) * INDENT}px`;
    const label = r.isOpen ? 'Close' : 'Open';
    box.append(
      r.inside
        ? el('button', {
            type: 'button',
            class: 'turn',
            'aria-expanded': String(r.isOpen),
            'aria-label': label,
            onclick: () => turn(r.key),
          })
        : el('span', { class: 'turn' }),
      ...DRAW[r.type](r).filter(Boolean),
    );
    return box;
  };
  const off = (r) =>
    el(
      'button',
      { type: 'button', class: 'off', title: 'Unpin', 'aria-label': `Unpin ${r.name}`, onclick: () => unpin(r.source) },
      '×',
    );
  const isChosen = (r) => {
    if (r.type === 'pin' || r.type === 'host') return termFor(sourceOf(r)) === chosen.source;
    if (r.type === 'file') return chosen.script === undefined ? r.ids.includes(chosen.id) : r.script === chosen.script;
    if (r.type === 'script') return r.id === chosen.script && chosen.function === undefined;
    return r.type === 'function' && r.who.script === chosen.script && r.who.range?.[0] === chosen.function;
  };
  const numberOf = (r) => (r.type === 'part' ? undefined : (r.events ?? r.n));
  return grid(app, 'nav', {
    rows,
    fixed: true,
    empty: 'No sources',
    attributes: (r) => ({ 'data-nav': r.key, 'data-type': r.type, chosen: isChosen(r) }),
    columns: [
      { key: 'name', title: 'Source', value: (r) => String(r.name ?? fnOf(r.who)), cell: line },
      {
        key: 'n',
        title: 'n',
        width: '44px',
        num: true,
        soft: true,
        value: numberOf,
        text: (r) => (numberOf(r) ? count(numberOf(r)) : ''),
        cell: (r, words) => (r.type === 'pin' ? off(r) : words),
      },
    ],
  });
}

/**
 * Something worked out from all events. While more of them come it is worked out now and then, and not for each
 * drawing: one follows each letter somebody types.
 */
export class NowAndThen {
  #later;
  #every;
  #known = { place: undefined, from: [], at: -Infinity, made: undefined };
  // later(ms) draws the page again after a while
  constructor(later, every = 1000) {
    this.#later = later;
    this.#every = every;
  }
  /** place: another one is worked out at once. from: what it is made of, compared piece by piece. */
  of(place, from, make) {
    const known = this.#known;
    const isHere = known.place === place;
    if (isHere && from.every((one, n) => one === known.from[n])) return known.made;
    const early = isHere ? known.at + this.#every - performance.now() : 0;
    if (early > 0) this.#later(early);
    else this.#known = { place, from, at: performance.now(), made: make(...from) };
    return this.#known.made;
  }
}
