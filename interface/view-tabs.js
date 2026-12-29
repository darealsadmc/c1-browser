// Several places of the same recording, one in sight. Each tab has a history of its own, see trail.js.
import { el } from './format.js';
import { Trail } from './trail.js';

const MOST = 20;

export class ViewTabs {
  #trails = [new Trail()];
  #at = 0;

  get trail() {
    return this.#trails[this.#at];
  }
  get at() {
    return this.#at;
  }
  /** The place each tab stands at. */
  get places() {
    return this.#trails.map((t) => t.now);
  }
  /** A tab beside this one that begins at the same place. Says whether there was room for it. */
  open() {
    if (this.#trails.length >= MOST) return false;
    const trail = new Trail();
    if (this.trail.now) trail.go(this.trail.now);
    this.#trails.splice(++this.#at, 0, trail);
    return true;
  }
  go(at) {
    if (this.#trails[at]) this.#at = at;
  }
  /** Closes a tab. Of the one in sight its neighbour takes the place; the last one stays. */
  close(at) {
    if (this.#trails.length < 2 || !this.#trails[at]) return;
    this.#trails.splice(at, 1);
    if (at < this.#at || this.#at === this.#trails.length) this.#at--;
  }
  clear() {
    this.#trails = [new Trail()];
    this.#at = 0;
  }
}

/** The words on a tab: its view, and what is open or filtered there. */
export const wordsOf = (place) => {
  if (!place) return ['…', ''];
  const { tab, said, query } = place;
  return [tab, said === tab ? query : said];
};

/** The tabs as buttons. go(at), close(at), open() */
export function tabBar(tabs, { go, close, open }) {
  if (tabs.places.length < 2) return [];
  const button = (text, onclick, more) => el('button', { type: 'button', class: 'plain', onclick, ...more }, ...text);
  const one = (place, at) => {
    const [view, more] = wordsOf(place);
    const title = [view, more].filter(Boolean).join('  ');
    return el(
      'span',
      { class: 'pin', 'data-key': `tab ${at}` },
      button([view, more && el('span', { class: 'soft' }, `  ${more}`)].filter(Boolean), () => go(at), { title, 'aria-current': at === tabs.at ? 'true' : undefined }), // prettier-ignore
      button(['×'], () => close(at), { class: 'plain off', title: 'Close (x)', 'aria-label': `Close ${title}` }),
    );
  };
  return [...tabs.places.map(one), button(['+'], open, { title: 'New tab from here (t)', 'aria-label': 'New tab' })];
}
