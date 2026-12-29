// Columns that a person made from a field inside of the requests, such as `sent:$.event.type`. Which there are is
// remembered on this computer; the worker reads the values, see src/request-fields.js.
import { PARTS, readField, sayField } from './request-fields.js';

const KEY = 'c1 request fields';
const MOST = 12;

export class RequestColumns {
  #store;
  #values; // Latest
  #names = [];
  constructor(store, values) {
    this.#store = store;
    this.#values = values;
    try {
      const names = JSON.parse(store.getItem(KEY)) ?? [];
      this.#names = names.filter((name) => typeof name === 'string' && readField(name)).slice(0, MOST);
    } catch {
      this.#names = []; // Written by another version, or by nobody
    }
  }
  get names() {
    return this.#names;
  }
  #put(names) {
    this.#names = names;
    this.#store.setItem(KEY, JSON.stringify(names));
  }
  /** Gives whether the text is a field. */
  add(text) {
    const field = readField(text);
    if (!field) return false;
    this.#put([...this.#names.filter((name) => name !== sayField(field)), sayField(field)].slice(-MOST));
    return true;
  }
  remove(name) {
    this.#put(this.#names.filter((n) => n !== name));
  }

  forget() {
    this.#values.forget();
  }
  want(question, count) {
    if (this.#names.length) this.#values.want({ ask: 'fields', names: this.#names, ...question }, count);
  }
  /** The columns, for grid(). */
  columns() {
    const { data } = this.#values;
    return this.#names.map((name) => {
      const values = new Map(data?.[name]);
      const { part, name: field } = readField(name);
      const about = `${PARTS[part]}: ${field}`;
      return { key: `field ${name}`, isMade: true, title: field.replace(/^\$\.?/, ''), about, width: 'minmax(60px, 0.8fr)', value: (i) => values.get(i.id), text: (i) => (values.get(i.id) === '' ? '(empty)' : (values.get(i.id) ?? '')) }; // prettier-ignore
    });
  }
}
