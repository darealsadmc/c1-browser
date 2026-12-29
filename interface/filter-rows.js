// The filter as rows: a field, a comparison and a value, each with a switch. The filter field stays the filter, and the
// rows are another way to write it. Only a row that is switched off exists here alone.
import { isNumber, NAMES, quoted, termsOf } from './filter.js';

export const ANY = ''; // Anywhere in the event
const TEXT = ['has', 'is', 'exactly'];
const NUMBER = ['=', '>', '>=', '<', '<='];
export const comparisons = (field) => {
  if (isNumber(field)) return NUMBER;
  return field === ANY ? ['has', 'matches', 'inside'] : TEXT;
};

function rowOf({ value: word, isNot, isText, inside }) {
  const row = (field, how, value) => ({ field, how, value, isNot, isOn: true });
  if (inside) return row(ANY, 'inside', word);
  // `"host:a.com"` in quotes is a text and not a field.
  const [, field, exactly, rest] = (!isText && /^([a-z]+)(-is)?:(.+)$/s.exec(word)) || [];
  const isField = NAMES.includes(field); // An address begins with `https:`, which is none
  if (exactly) return isField && !isNumber(field) ? row(field, 'exactly', rest) : row(ANY, 'has', word);
  if (isField && isNumber(field)) {
    const [, how, value] = /^(>=|<=|>|<|=)?(.*)$/s.exec(rest);
    return row(field, how ?? '=', value);
  }
  if (isField && /^=./s.test(rest)) return row(field, 'is', rest.slice(1));
  if (isField) return row(field, 'has', /^\\+=/.test(rest) ? rest.slice(1) : rest);
  const [, pattern] = (!isText && /^\/(.+)\/$/s.exec(word)) || [];
  return pattern ? row(ANY, 'matches', pattern.replace(/\\(.)/gs, (all, c) => (c === '/' ? c : all))) : row(ANY, 'has', word); // prettier-ignore
}

/** The rows of a filter: [{ field, how, value, isNot, isOn }]. */
export const rowsOf = (query) => termsOf(query).map(rowOf);

// The ways to write a row, the plainest first.
function waysToWrite({ field, how, value }) {
  if (how === 'matches') return [value, value.replace(/\\.|\//gs, (c) => (c === '/' ? '\\/' : c))].map((p) => `/${p}/`);
  const text = value.trim();
  if (how === 'inside') {
    const [, part, rest] = /^([a-z-]+:)(.*)$/s.exec(text) ?? [text, '', text];
    return [text, part + quoted(rest)];
  }
  if (field === ANY) return /^[-/]/.test(text) ? [quoted(text)] : [text, quoted(text)];
  if (isNumber(field)) return [`${field}:${how === '=' ? '' : how}${text}`];
  if (how === 'exactly') return [text, quoted(text)].map((value) => `${field}-is:${value}`);
  const all = how === 'is' ? `=${text}` : text.replace(/^(?=\\*=)/, '\\');
  return [`${field}:${all}`, `${field}:${quoted(all)}`];
}
const NEXT = ' z/'; // Another word behind it, which a word with an open end would take in
function saysThis(word, { field, how, value, isNot }) {
  const [row, next, ...more] = rowsOf(word + NEXT);
  const wanted = how === 'matches' ? value : value.trim();
  const isSame = row.field === field && row.how === how && row.value === wanted && row.isNot === isNot;
  return isSame && next?.value === NEXT.trim() && !more.length;
}

/** One row in the language of the filter field, or '' when it has no value that can be used yet. */
export function wordOf(row) {
  if (!row.value.trim()) return '';
  const ways = waysToWrite(row).map((word) => `${row.isNot ? '-' : ''}${word}`);
  const word = ways.find((w) => saysThis(w, row));
  // The filter field says what is wrong with a number. A pattern or a field with an open end is not written.
  return word ?? (isNumber(row.field) && !/\s/.test(ways[0]) ? ways[0] : '');
}

/** The filter that the rows say. Those that are off are not in it. */
export const queryOf = (rows) =>
  rows
    .filter((r) => r.isOn)
    .map(wordOf)
    .filter(Boolean)
    .join(' ');

/** The rows after somebody wrote in the filter field: what it says now, and between that the rows that are off. */
export function merged(rows, query) {
  if (queryOf(rows) === query.trim()) return rows;
  const now = rowsOf(query);
  rows.forEach((r, n) => r.isOn || now.splice(Math.min(n, now.length), 0, r));
  return now;
}

// Filters somebody kept under a name on this computer, with the rows that are off.
const KEY = 'c1 filter rows';
const BEFORE = 'c1 filters'; // Rows as they were when a field of a request was written as a text
const isRow = (r) =>
  r && [r.field, r.how, r.value].every((v) => typeof v === 'string') && (r.field === ANY || NAMES.includes(r.field));

const asNow = (r) => (r.field === ANY && r.how === 'has' && termsOf(r.value)[0]?.inside ? { ...r, how: 'inside' } : r);

export class KeptFilters {
  #store;
  #all = {}; // Name -> rows
  constructor(store) {
    this.#store = store;
    try {
      const kept = store.getItem(KEY);
      for (const [name, rows] of Object.entries(JSON.parse(kept ?? store.getItem(BEFORE)) ?? {}))
        if (Array.isArray(rows) && rows.length && rows.every(isRow)) this.#all[name] = kept ? rows : rows.map(asNow);
    } catch {
      this.#all = {}; // Written by another version, or by nobody
    }
  }
  get names() {
    return Object.keys(this.#all).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  }
  rows(name) {
    return Object.hasOwn(this.#all, name) ? this.#all[name].map((r) => ({ ...r })) : null;
  }
  /** Without rows the filter of this name goes. */
  keep(name, rows = []) {
    const { [name]: _, ...others } = this.#all;
    this.#all = rows.length ? { ...others, [name]: rows.map((r) => ({ ...r })) } : others;
    this.#store.setItem(KEY, JSON.stringify(this.#all));
  }
}
