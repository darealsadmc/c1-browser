// The filter as rows: a field, a comparison and a value, each with a switch. The filter field stays the filter, and the
// rows are another way to write it. Only a row that is switched off exists here alone.
import { isNumber, NAMES, termsOf } from './filter.js';

export const ANY = ''; // Anywhere in the event
const TEXT = { has: '', is: '=' };
const NUMBER = ['=', '>', '>=', '<', '<='];
export const comparisons = (field) => {
  if (isNumber(field)) return NUMBER;
  return field === ANY ? ['has', 'matches'] : Object.keys(TEXT);
};

function rowOf({ value: word, isNot, isText }) {
  const row = (field, how, value) => ({ field, how, value, isNot, isOn: true });
  // `"host:a.com"` in quotes is a text and not a field.
  const [, field, rest] = (!isText && /^([a-z]+):(.+)$/s.exec(word)) || [];
  const isField = NAMES.includes(field); // An address begins with `https:`, which is none
  if (isField && isNumber(field)) {
    const [, how, value] = /^(>=|<=|>|<|=)?(.*)$/s.exec(rest);
    return row(field, how ?? '=', value);
  }
  if (isField) return rest.length > 1 && rest[0] === '=' ? row(field, 'is', rest.slice(1)) : row(field, 'has', rest);
  const [, pattern] = (!isText && /^\/(.+)\/$/s.exec(word)) || [];
  return pattern ? row(ANY, 'matches', pattern) : row(ANY, 'has', word);
}

/** The rows of a filter: [{ field, how, value, isNot, isOn }]. */
export const rowsOf = (query) => termsOf(query).map(rowOf);

/** One row in the language of the filter field, or '' when it has no value yet. */
export function wordOf({ field, how, value, isNot }) {
  // The language has no way to write a quote inside of quotes.
  const text = value.replaceAll('"', '').trim();
  if (!text) return '';
  const not = isNot ? '-' : '';
  if (how === 'matches') return `${not}/${value}/`;
  if (field !== ANY && isNumber(field)) return `${not}${field}:${how === '=' ? '' : how}${text}`;
  const all = `${TEXT[how] ?? ''}${text}`;
  const looksLikeMore = field === ANY && (/^[-/]/.test(all) || NAMES.includes(/^[a-z]+(?=:)/.exec(all)?.[0]));
  const mustQuote = /\s/.test(all) || looksLikeMore;
  return `${not}${field === ANY ? '' : `${field}:`}${mustQuote ? `"${all}"` : all}`;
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
const KEY = 'c1 filters';
const isRow = (r) =>
  r && [r.field, r.how, r.value].every((v) => typeof v === 'string') && (r.field === ANY || NAMES.includes(r.field));

export class KeptFilters {
  #store;
  #all = {}; // Name -> rows
  constructor(store) {
    this.#store = store;
    try {
      for (const [name, rows] of Object.entries(JSON.parse(store.getItem(KEY)) ?? {}))
        if (Array.isArray(rows) && rows.length && rows.every(isRow)) this.#all[name] = rows;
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
