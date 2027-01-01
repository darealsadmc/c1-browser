// The marks of the open recording: which event or script each stands on, for the views, the filter and the worker.
import { el, say } from './format.js';
import { KnownMarks, wordsOf } from './known-marks.js';
import { markForm, markLines } from './mark-menu.js';
import { markedAs } from './name-lines.js';

const LONGEST_ABOUT = 300; // Letters of what the row said

export class Marks {
  #names;
  #tell;
  #known = new KnownMarks();
  #from; // The list of given-names.js that #known was made of
  #digests;
  #shown = []; // Lines in the details, { box, draw }
  round = 0; // Another number after every change of what stands on the events
  /** names: given-names.js. digests: script-digests.js. tell: sends a message to the worker. */
  constructor(names, { digests, tell }) {
    this.#digests = digests;
    this.#names = names;
    this.#tell = tell;
  }

  forget() {
    this.#known = new KnownMarks();
    this.#from = undefined;
  }
  get hasScripts() {
    return this.#known.hasScripts;
  }
  get hasAny() {
    return this.#names.marks.length > 0;
  }
  of(item) {
    return item.marked ? this.#known.of(item.id) : [];
  }
  ofScript(id) {
    return this.#known.ofScript(this.#digests.get(id));
  }

  /** Takes the marks that were read, if they are others. Says whether they were. */
  refresh(items) {
    if (this.#from === this.#names.marks) return false;
    this.#from = this.#names.marks;
    this.#known = new KnownMarks(this.#from);
    const all = items.filter(Boolean);
    for (const item of all) delete item.marked;
    this.#known.add(all);
    this.#put(items);
    this.#shown = this.#shown.filter(({ box }) => box.isConnected);
    for (const { draw } of this.#shown) draw();
    return true;
  }
  /** More was recorded. */
  add(fresh, items) {
    if (this.#known.add(fresh)) this.#put(items);
  }
  // The filter reads the words from the event itself, here and in the worker.
  #put(items) {
    this.round++;
    const marked = this.#known.all().map(([id, marks]) => [id, wordsOf(marks)]);
    for (const [id, words] of marked) items[id - 1].marked = words;
    this.#tell({ marked });
  }

  /** The form for one event or for { script, url }. close() is called when the browser took the mark. */
  async form(thing, close) {
    const digest = thing.script !== undefined && (await this.#digests.of(thing.script));
    if (thing.script !== undefined && !digest) return null; // Its text was not recorded
    const on = digest ? { script: digest } : markedAs(thing);
    const about = (digest ? (thing.url ?? '') : say(thing)).slice(0, LONGEST_ABOUT);
    return markForm(digest ? this.ofScript(thing.script) : this.of(thing), {
      save: (color, text) => this.#names.mark(on, color, text, about),
      fault: () => this.#names.error,
      close,
    });
  }

  /** The marks as lines in the details. They stay right when somebody marks the thing while it is open. */
  lines(thing) {
    const box = el('div', { class: 'mark-lines' });
    const marksOf = () => (thing.script !== undefined ? this.ofScript(thing.script) : this.of(thing));
    const draw = () => box.replaceChildren(...markLines(marksOf()));
    draw();
    this.#shown.push({ box, draw });
    if (thing.script !== undefined && this.#known.hasScripts) this.#digests.of(thing.script).then(draw);
    return box;
  }
}
