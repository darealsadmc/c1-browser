// The small picture in the row of a request, and the format of an answer that is something else than its Content-Type
// says. The worker reads one answer after the other, those of the rows in sight only.
import { el } from './format.js';

const MOST = 2000; // Answers that are remembered
const isImage = (item) => item.holds === 'image';

/** The words for a file whose Content-Type says something else. */
export const isReally = ({ format, isText }) => format ?? (isText ? 'text' : 'unknown format');

export class SmallPictures {
  #ask;
  #known = new Map(); // Key of an answer -> what the worker said, or nothing yet
  #waiting = [];
  #isBusy = false;
  constructor(ask) {
    this.#ask = ask;
  }
  forget() {
    this.#known = new Map();
    this.#waiting = [];
    this.#isBusy = false;
  }

  /** The element for a row. It fills itself, and morph.js leaves it alone as long as the row is of the same answer. */
  // isNarrow: there is only room for the sign of a false Content-Type.
  of(item, isNarrow) {
    if (!item.received) return undefined;
    const key = `small ${item.id} ${item.received}`;
    const kind = isNarrow ? 'small is-narrow' : isImage(item) ? 'small is-image' : 'small';
    const box = el('span', { class: kind, 'data-key': `${key}${isNarrow ? ' narrow' : ''}`, 'data-own': true });
    const known = this.#known.get(key);
    if (known) this.#fill(box, known);
    else if (!this.#known.has(key)) {
      this.#known.set(key, undefined);
      this.#waiting.push({ key, id: item.id });
      // Once the row is on the page.
      if (!this.#isBusy) setTimeout(() => this.#work());
      this.#isBusy = true;
    }
    return box;
  }

  async #work() {
    const known = this.#known;
    const boxes = (key) => document.querySelectorAll(`.small:is([data-key="${key}"], [data-key="${key} narrow"])`);
    while (this.#waiting.length) {
      const { key, id } = this.#waiting.shift();
      if (!boxes(key).length) {
        known.delete(key); // Scrolled away. It asks again when it comes back
        continue;
      }
      const found = await this.#ask({ ask: 'small', id });
      if (known !== this.#known) return; // Of another recording
      known.set(key, found?.error ? {} : (found ?? {}));
      if (known.size > MOST) known.delete(known.keys().next().value);
      for (const box of boxes(key)) this.#fill(box, known.get(key));
    }
    this.#isBusy = false;
  }

  #fill(box, found) {
    const { picture, large, says, isOther } = found;
    const nodes = [];
    const isNarrow = box.classList.contains('is-narrow');
    if (picture && !isNarrow) {
      const canvas = el('canvas');
      canvas.width = picture.width;
      canvas.height = picture.height;
      canvas.getContext('2d').drawImage(picture, 0, 0);
      nodes.push(canvas);
    }
    if (large && !isNarrow) {
      const { width, height, most } = large;
      const title = `${width} × ${height}: over ${most / 1e6} million pixels, so it is not unpacked for this row`;
      nodes.push(el('span', { class: 'soft', title }, `${Math.round((width * height) / 1e6)} MP`));
    }
    if (isOther)
      nodes.push(
        el(
          'b',
          { class: 'bad', title: `${isReally(found)}, content-type ${says}` },
          isNarrow ? '≠' : `≠ ${isReally(found)}`,
        ),
      );
    if (!nodes.length) box.classList.remove('is-image'); // Nothing to draw, so it keeps no place
    box.replaceChildren(...nodes);
  }
}
