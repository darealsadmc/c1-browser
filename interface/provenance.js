// The way a value of a VM was made, in a card beside the pointer: where it began, then each operation up to the value.
// A click on the same row opens all of it, see vm-detail.js.
import { count, el } from './format.js';
import { chainOf } from './value-chain.js';

const PAUSE = 250; // Milliseconds the pointer rests before anything is worked out
const WORDS = { reading: 'read', outside: 'outside', unknown: 'not known', input: 'input', constant: 'constant' };

function card(title, { begins, more, steps, gap, left, isCut }) {
  const line = (at, text, value) =>
    el('li', {}, el('span', { class: 'soft num' }, `@${at}`), el('span', { class: 'cut' }, text), el('span', { class: 'cut soft' }, value)); // prettier-ignore
  const operations = steps.map((m) => line(m.step, `${m.name || 'it'} = ${m.formula}`, m.value));
  if (gap >= 0)
    operations.splice(gap, 0, el('li', { class: 'soft' }, `${isCut ? '≥' : ''}${count(left)} more operations`));
  return [
    el('strong', {}, title),
    el('ol', {}, ...begins.map((e) => line(e.step, e.name ?? WORDS[e.kind], e.value)), more > 0 && el('li', { class: 'soft' }, `${count(more)} more beginnings`)), // prettier-ignore
    operations.length > 0 && el('ol', {}, ...operations),
  ].filter(Boolean);
}

export class Provenance {
  #ask;
  #box = el('div', { id: 'provenance', role: 'tooltip', hidden: true });
  #known = new Map(); // what was asked -> its answer
  #timer;
  #wanted = '';
  #isAsking = false;
  /** ask(slot, n): the answer of the VM worker to `origin`. */
  constructor(ask) {
    this.#ask = ask;
    document.body.append(this.#box);
  }

  forget() {
    this.#known.clear();
    this.hide();
  }
  hide() {
    clearTimeout(this.#timer);
    this.#wanted = '';
    this.#box.hidden = true;
  }
  /** The pointer is on a value: { slot, n, title } at { x, y }. */
  point(value, at) {
    const key = `${value.slot} ${value.n}`;
    if (key === this.#wanted) return;
    this.hide();
    this.#wanted = key;
    this.#timer = setTimeout(() => this.#show(key, value, at), PAUSE);
  }
  async #show(key, { slot, n, title }, at) {
    if (!this.#known.has(key)) {
      // The worker answers one after the other, so a pointer that travels over many rows must not leave a queue there.
      if (this.#isAsking) return;
      this.#isAsking = true;
      const answer = await this.#ask(slot, n).finally(() => (this.#isAsking = false));
      this.#known.set(key, answer);
    }
    const answer = this.#known.get(key);
    if (this.#wanted !== key || answer.error) return;
    this.#box.replaceChildren(...card(title, chainOf(answer)));
    this.#box.hidden = false;
    const { width, height } = this.#box.getBoundingClientRect();
    const below = at.y + 16 + height < innerHeight;
    this.#box.style.left = `${Math.max(4, Math.min(innerWidth - width - 4, at.x + 12))}px`;
    this.#box.style.top = `${Math.max(4, below ? at.y + 16 : at.y - height - 8)}px`;
  }
}
