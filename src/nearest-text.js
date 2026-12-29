// Of all that a script handed out, the text that is most like the one a request sent: the same fields with other
// values. Then the replay ran the right code and only some values differ, which is another fault than not finding it.
import { deepFields } from './deep-fields.js';
import { Buffer } from './platform.js';

const MOST_TEXTS = 200; // Compared for one request
const LARGEST = 1 << 20; // Characters
const FEWEST = 2; // Fields that have to be the same ones

const textOf = (sent) => (typeof sent === 'string' ? sent : Buffer.from(sent).toString('utf8'));
// A value that holds fields itself differs whenever one of them does.
const fieldsOf = (text) => new Map(deepFields(text).flatMap((f) => (f.opened ? [] : [[f.name, f.text]])));

export class Nearest {
  #wanted;
  #size;
  #tried = 0;
  #best;
  constructor(sent) {
    const text = sent === undefined ? '' : textOf(sent);
    this.#size = text.length;
    this.#wanted = this.#size && this.#size <= LARGEST ? fieldsOf(text) : new Map();
  }
  /** `text` was handed to `to`. */
  take(text, to) {
    const isAlike = text.length > this.#size / 2 && text.length < this.#size * 2;
    if (this.#wanted.size < FEWEST || !isAlike || this.#tried++ >= MOST_TEXTS) return;
    const fields = fieldsOf(text);
    const common = [...this.#wanted.keys()].filter((name) => fields.has(name));
    const other = common.filter((name) => fields.get(name) !== this.#wanted.get(name));
    if (common.length < FEWEST || common.length * 2 < this.#wanted.size) return;
    const equal = common.length - other.length;
    const best = this.#best;
    if (best && (best.common > common.length || (best.common === common.length && best.equal >= equal))) return;
    const missing = [...this.#wanted.keys()].filter((name) => !fields.has(name));
    this.#best = { to, fields: this.#wanted.size, common: common.length, equal, other, missing };
  }
  /** { to, fields, common, equal, other, missing }: `other` are names of fields with another value. */
  get found() {
    return this.#best;
  }
}
