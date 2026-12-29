// The origin of one field of what a page sent, for people and agents: which readings are in it, which function read
// each, and which function put the value there, with places in the script that is recorded.
import { lastName } from './field-way.js';
import { Places } from './places.js';

const MOST_CALLERS = 3;
const MOST_READERS = 3; // Functions that read the same thing for one field

const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** `script` is one of a session: { url, source, line, column }. */
export class FieldOrigin {
  #script;
  #places;
  constructor(script) {
    this.#script = script;
    if (typeof script?.source === 'string') this.#places = new Places(script.source, script);
  }

  /**
   * { put, readings } of a field as fieldsFrom() of src/payload.js gives it.
   *   put: { by, callers, isExact }, `isExact` when the place is the very one where the name of the field is written
   *   readings: [{ name, how, calls: [{ v, by }] | undefined, by: [place] }], without `calls` when they are too many
   */
  of({ name, from, put, reads }) {
    const readings = [...from].map(([reading, how]) => {
      const calls = reads?.filter((r) => r.name === reading).map((r) => ({ v: r.v, by: this.#placeOf(r.by) }));
      const by = new Map((calls ?? []).filter((c) => c.by).map((c) => [`${c.by.line}:${c.by.column}`, c.by]));
      return { name: reading, how, calls, by: [...by.values()].slice(0, MOST_READERS) };
    });
    if (!put) return { put: null, readings };
    const at = put.writes ? this.#writtenIn(put, lastName(name)) : undefined;
    const by = this.#placeOf(put, at);
    const callers = put.callers.slice(0, MOST_CALLERS).map((c) => this.#placeOf(c));
    return { put: { by, callers, isExact: at !== undefined }, readings };
  }

  // { fn, url, line, column }, as places are written everywhere.
  #placeOf(code, at = code?.start) {
    if (!code) return null;
    return { fn: code.name, url: this.#script?.url, ...this.#places?.placeOf(at) };
  }
  // Where a function writes the name of a field, when it does so in one place only. V8's trace does not tell the
  // line.
  #writtenIn({ start, end }, name) {
    const text = this.#places && this.#script.source.slice(start, end);
    if (!text || !name) return undefined;
    const found = [...text.matchAll(new RegExp(`(?<![\\w$])${escaped(name)}(?![\\w$])`, 'g'))];
    return found.length === 1 ? start + found[0].index : undefined;
  }
}
