// The panel below the filter field: one line for each part of the filter. What the rows are is in filter-rows.js.
import { ANY, comparisons, KeptFilters, merged, queryOf, wordOf } from './filter-rows.js';
import { NAMES } from './filter.js';
import { el } from './format.js';

const WORDS = {
  has: ['contains', 'does not contain'],
  is: ['is', 'is not'],
  exactly: ['is exactly', 'is not exactly'], // Also in upper and lower case
  matches: ['matches', 'does not match'],
  inside: ['has the field', 'does not have the field'],
  '=': ['=', '≠'],
  '>': ['>', 'not >'],
  '>=': ['≥', 'not ≥'],
  '<': ['<', 'not <'],
  '<=': ['≤', 'not ≤'],
};
const ORDERED = ['>', '>=', '<', '<='];
const option = (value, text, selected) => el('option', { value, selected }, text);
const button = (text, onclick, more = {}) => el('button', { type: 'button', class: 'plain', onclick, ...more }, text);
const fresh = () => ({ field: 'host', how: 'has', value: '', isNot: false, isOn: true });

export class FilterPanel {
  node = el('div', { class: 'filter-rows' });
  #rows = [];
  #kept;
  #change;
  // change(query) puts the filter into the field
  constructor(change, store = localStorage) {
    this.#change = change;
    this.#kept = new KeptFilters(store);
  }

  // The filter field says something else now.
  follow(query) {
    const rows = merged(this.#rows, query);
    if (rows === this.#rows && this.node.childElementCount) return;
    this.#rows = rows;
    this.#draw();
  }

  #set(rows, focus) {
    this.#rows = rows;
    this.#draw();
    this.#change(queryOf(rows));
    if (focus !== undefined) this.node.querySelectorAll('.value')[focus]?.focus();
  }
  #put(n, change) {
    this.#set(this.#rows.with(n, { ...this.#rows[n], ...change }));
  }

  #comparison(row, n) {
    const options = comparisons(row.field).flatMap((how) => {
      const isRare = ORDERED.includes(how); // `not >` is `≤`, and is only there when somebody wrote it
      return [false, true]
        .filter((isNot) => !isNot || !isRare || (row.how === how && row.isNot))
        .map((isNot) => option(`${isNot ? '-' : ''}${how}`, WORDS[how][Number(isNot)], row.how === how && row.isNot === isNot)); // prettier-ignore
    });
    const onchange = ({ target: { value } }) =>
      this.#put(n, { how: value.replace(/^-/, ''), isNot: value.startsWith('-') });
    return el('select', { class: 'how', 'aria-label': 'Comparison', onchange }, ...options);
  }
  #line(row, n) {
    const onfield = ({ target: { value: field } }) => {
      const how = comparisons(field).includes(row.how) ? row.how : comparisons(field)[0];
      this.#put(n, { field, how });
    };
    const fields = [ANY, ...NAMES].map((name) => option(name, name || 'anywhere', name === row.field));
    // The line stays as it is while somebody types in it.
    const isUnusable = (r) => (r.value.trim() && !wordOf(r) ? 'true' : 'false');
    const oninput = ({ target: { value }, target }) => {
      this.#rows = this.#rows.with(n, { ...this.#rows[n], value });
      target.setAttribute('aria-invalid', isUnusable(this.#rows[n]));
      this.#change(queryOf(this.#rows));
    };
    return el(
      'div',
      { class: 'filter-row', 'data-off': row.isOn ? undefined : true },
      el('input', { type: 'checkbox', checked: row.isOn, 'aria-label': 'On', title: 'On or off', onchange: (e) => this.#put(n, { isOn: e.target.checked }) }), // prettier-ignore
      el('select', { class: 'field', 'aria-label': 'Field', onchange: onfield }, ...fields),
      this.#comparison(row, n),
      el('input', { class: 'value', type: 'text', value: row.value, 'aria-label': 'Value', 'aria-invalid': isUnusable(row), placeholder: row.how === 'inside' ? 'sent:$.event.type=move' : undefined, spellcheck: 'false', autocomplete: 'off', oninput }), // prettier-ignore
      button('×', () => this.#set(this.#rows.toSpliced(n, 1)), { title: 'Remove', 'aria-label': 'Remove' }),
    );
  }
  #forget(name) {
    this.#kept.keep(name);
    this.#draw();
  }
  #foot() {
    const { names } = this.#kept;
    const name = el('input', { class: 'name', type: 'text', placeholder: 'Name', 'aria-label': 'Name of the filter', maxlength: '40' }); // prettier-ignore
    const keep = (e) => {
      e.preventDefault();
      if (!name.value.trim() || !queryOf(this.#rows)) return;
      this.#kept.keep(name.value.trim(), this.#rows);
      this.#draw();
    };
    const kept = names.map((n) =>
      el(
        'span',
        { class: 'pin' },
        button(n, () => this.#set(this.#kept.rows(n)), { title: queryOf(this.#kept.rows(n)) }),
        button('×', () => this.#forget(n), { class: 'plain off', title: 'Forget', 'aria-label': `Forget ${n}` }), // prettier-ignore
      ),
    );
    return el(
      'div',
      { class: 'filter-foot' },
      button('Add row', () => this.#set([...this.#rows, fresh()], this.#rows.length)),
      el('form', { onsubmit: keep }, name, el('button', { class: 'plain' }, 'Keep')), // prettier-ignore
      ...kept,
    );
  }
  // Whoever changes a row with keys stays on what they change.
  #draw() {
    const at = document.activeElement;
    const n = [...this.node.querySelectorAll('.filter-row')].findIndex((line) => line.contains(at));
    const nth = n < 0 ? -1 : [...this.node.children[n].children].indexOf(at);
    this.node.replaceChildren(...this.#rows.map((row, k) => this.#line(row, k)), this.#foot());
    if (nth >= 0) this.node.querySelectorAll('.filter-row')[n]?.children[nth].focus();
  }
}
