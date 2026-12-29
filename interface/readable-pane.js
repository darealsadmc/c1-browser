// The readable form of a script beside its original. `c1 deobfuscate` makes it, because decoders are found in a replay,
// and writes it into the source map; this pane shows it and keeps both sides at the same place.
import { besideText } from './beside-text.js';
import { CodeView } from './code-view.js';
import { count, el } from './format.js';
import { morphChildren } from './morph.js';
import { Places } from './places.js';

const ORIGINAL = 'original';
const READABLE = 'readable';

export class ReadablePane {
  #ask;
  #original;
  #view;
  #docs = new Map(); // Script -> its readable form, laid out
  #script;
  #found = null; // What the last place became: { places, isExact, isMade }, and which of them is shown
  #turn = 0;
  #asked = 0;
  #seen = {}; // The place that each side was brought to by the other one
  #isShown = true;
  #close;

  // original: the view of the code beside it. close() draws it again without this pane.
  constructor({ ask, original, close }) {
    this.#ask = ask;
    this.#original = original;
    this.#close = close;
    this.#view = new CodeView({
      moved: () => this.#moved(READABLE),
      event() {},
      xref() {},
      site() {},
      follow() {},
      resultOf: () => '',
    });
    this.bar = el('div', { class: 'toolbar code-bar' });
    this.box = el('div', { class: 'code-pane readable', hidden: true }, this.bar, this.#view.scroller);
  }
  forget() {
    this.#docs.clear();
    this.show(undefined);
  }
  /** Takes the text of a source map and gives the script that it belongs to. */
  async open(text) {
    const made = await this.#ask({ ask: 'readable', text });
    if (made.error) throw new Error(made.error);
    this.#docs.set(made.script, { ...made.doc, places: new Places(made.doc.text, made.doc) });
    this.#isShown = true;
    if (this.#script === made.script) this.#script = undefined;
    return made.script;
  }
  /** The script that the original side shows now. */
  show(script) {
    const doc = this.#docs.get(script);
    this.box.hidden = !doc || !this.#isShown;
    if (this.box.hidden) return;
    if (this.#script !== script) {
      this.#script = script;
      this.#found = null;
      this.#seen = {};
      this.#view.show(doc);
    }
    this.#moved(ORIGINAL);
    this.#draw();
  }
  has(script) {
    return this.#docs.has(script);
  }
  get isShown() {
    return this.#isShown;
  }
  toggle() {
    this.#isShown = !this.#isShown;
    this.#close();
  }

  async #moved(side) {
    if (this.box.hidden) return;
    const from = side === ORIGINAL ? this.#original : this.#view;
    const at = from.chosenAt;
    if (at === undefined || at === this.#seen[side]) return;
    this.#seen[side] = at;
    const asked = ++this.#asked;
    const found = await this.#ask({ ask: 'beside', id: this.#script, side, at });
    if (asked !== this.#asked || found.error) return;
    this.#found = { ...found, side };
    this.#turn = 0;
    this.#follow();
  }
  // Brings the other side to what was found, which is no new question.
  #follow() {
    const { places, side } = this.#found;
    const [other, name] = side === ORIGINAL ? [this.#view, READABLE] : [this.#original, ORIGINAL];
    const at = places[this.#turn];
    if (at !== undefined) {
      this.#seen[name] = at;
      other.goTo(at);
    }
    this.#draw();
  }
  #next(by) {
    const { length } = this.#found.places;
    this.#turn = (this.#turn + by + length) % length;
    this.#follow();
  }
  #draw() {
    const { places = [] } = this.#found ?? {};
    const button = (text, onclick, title) => el('button', { class: 'plain', type: 'button', onclick, title }, text);
    const { asIs } = this.#view.state;
    const layout = () => {
      this.#view.setLayout(!asIs);
      this.#draw();
    };
    morphChildren(
      this.bar,
      el(
        'div',
        {},
        el('b', {}, 'Readable'),
        el(
          'div',
          { class: 'chips' },
          el('button', { type: 'button', 'aria-pressed': String(asIs), onclick: layout }, 'As is'),
        ),
        places.length > 1 && button('‹', () => this.#next(-1), 'Copy before'),
        places.length > 1 && el('span', { class: 'soft' }, `${count(this.#turn + 1)}/${count(places.length)}`),
        places.length > 1 && button('›', () => this.#next(1), 'Next copy'),
        el('span', { class: 'facts cut soft', 'data-key': 'beside' }, this.#found ? besideText(this.#found) : ''),
        button('×', () => this.toggle(), 'Close'),
      ),
    );
  }
}
