// Where code is shown: the view of its own, the pane below a table that follows the chosen row, and small in the
// details.
import { CodeView } from './code-view.js';
import { bytes, codeName, el, fnOf, plural, resultOf, spot } from './format.js';
import { hideMenu, showMenu } from './column-menu.js';
import { morphChildren } from './morph.js';
import { nameForm } from './name-form.js';
import { Places } from './places.js';
import { ReadablePane } from './readable-pane.js';

const KEPT = 6; // Scripts that stay laid out
const OPEN = 12; // Tabs of scripts
const button = (text, onclick, more = {}) => el('button', { class: 'plain', type: 'button', onclick, ...more }, text);
const placeIn = (doc, who) => who.offset ?? doc.places.offsetOf(who) ?? who.range?.[0] ?? 0;

export class Code {
  #app;
  #ask;
  #docs = new Map();
  #views = {}; // tab and dock
  #marked = new Map(); // What the marks of each were asked for
  #search = el('input', {
    type: 'search',
    class: 'code-find',
    placeholder: 'Find: text  /re/  1:24620  @24619',
    title:
      'Text in the script, /regular expression/, line:column of the file, or @offset. Enter and Shift+Enter go on and back. Ctrl+F',
    'aria-label': 'Find in code',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  #bar = el('div', { class: 'toolbar code-bar' });
  #tab; // The box of the tab
  #files = []; // Scripts that were opened there and not closed
  #readable;
  #both = el('div', { class: 'code-both' });
  #fileBar = el('div', { class: 'bar code-files', hidden: true });
  #dockBar = el('div', { class: 'toolbar code-bar' });

  constructor({ app, ask, dock }) {
    this.#app = app;
    this.#ask = ask;
    this.#views.tab = this.#newView(() => this.#drawBar());
    this.#readable = new ReadablePane({ ask, original: this.#views.tab, close: () => this.#drawBar() });
    this.#views.dock = this.#newView(() => this.#drawDock());
    this.#tab = el('div', { class: 'code-pane' }, this.#fileBar, this.#bar, this.#both);
    this.#both.append(this.#views.tab.scroller, this.#readable.box);
    dock.append(this.#dockBar, this.#views.dock.scroller);
    this.#search.oninput = () => this.view.doc && this.view.find(this.#search.value);
    this.#search.onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      this.view.step(e.shiftKey ? -1 : 1);
    };
  }
  get view() {
    return this.#views.tab;
  }

  #newView(moved) {
    const app = this.#app;
    const view = new CodeView({
      moved,
      event: app.event,
      xref: app.function,
      site: app.site,
      follow: (who) => this.open(who.range ? { ...who, offset: who.range[0] } : who),
      resultOf: (id) => (app.item(id) ? resultOf(app.item(id)) : ''),
      menu: (at, e) => this.#nameAt(view, at, e),
    });
    return view;
  }

  // The text of a script and how it is laid out; made by the worker, because that takes a moment for a large one.
  async doc(id) {
    const known = this.#docs.get(id);
    this.#docs.delete(id);
    const doc =
      known ??
      this.#ask({ ask: 'text', id }).then((d) => {
        if (d.error) throw new Error(d.error);
        return { ...d, places: new Places(d.text, d) };
      });
    this.#docs.set(id, doc);
    if (this.#docs.size > KEPT) this.#docs.delete(this.#docs.keys().next().value);
    doc.catch?.(() => this.#docs.delete(id));
    return doc;
  }
  forget() {
    this.#docs.clear();
    this.#marked.clear();
    this.#given.clear();
    this.#files = [];
    this.#readable.forget();
    this.#drawFiles();
    for (const v of Object.values(this.#views)) v.clear();
  }

  // Opens a place, `who` as stacks name it, in the view of its own.
  async open(who) {
    this.#app.leave();
    this.#app.state.code = who.script;
    this.#app.open('Code', undefined, false);
    await this.#put(this.view, who);
    if (this.#app.state.code === who.script) this.#app.arrive();
  }
  // The same without a step for back and forward. place: what the view gave as its own.
  show({ id, at, height }) {
    return this.#put(this.view, { script: id, offset: at }, height);
  }
  async #put(view, who, height) {
    try {
      const doc = await this.doc(who.script);
      view.show(doc, who.line === undefined && who.offset === undefined ? undefined : placeIn(doc, who), height);
      // With the code: above it the bar can take several lines, and code that is there must not move down.
      if (view === this.#views.tab) this.#drawBar();
      this.#mark(view, doc);
    } catch (e) {
      view.clear(e.message);
    }
  }
  // Marks grow with the recording, and follow the filter and the chosen time.
  async #mark(view, doc) {
    this.#give(view, doc);
    const { about, count } = this.#app.recorded();
    const question = JSON.stringify([doc.id, about]);
    const last = this.#marked.get(view);
    if (last?.question === question && (last.count === count || Date.now() - last.at < 1500)) return;
    this.#marked.set(view, { question, count, at: Date.now() });
    const marks = await this.#ask({ ask: 'marks', id: doc.id, ...about });
    if (view.doc !== doc || marks.error) return;
    view.setMarks(marks);
    this.#drawBar();
  }

  // --- Names somebody gave: over those of the file wherever the same thing stands
  #given = new Map(); // view -> { id, known }
  async #give(view, doc) {
    const { names, digests } = this.#app;
    const last = this.#given.get(view);
    if (last?.id === doc.id && last.known === names.known) return;
    this.#given.set(view, { id: doc.id, known: names.known });
    const digest = await digests.of(doc.id);
    const mine = names.ofScript(digest).filter((n) => n.kind !== 'handler');
    const places = mine.length ? await this.#ask({ ask: 'places', id: doc.id, things: mine }) : [];
    if (view.doc !== doc) return;
    const title = (n, { at, end }) => [doc.text.slice(at, end), n.note].filter(Boolean).join('\n');
    const given = (Array.isArray(places) ? places : []).flatMap((list, k) =>
      list.map((p) => ({ ...p, name: mine[k].name, title: title(mine[k], p) })),
    );
    view.setNames(given.sort((a, b) => a.at - b.at));
  }
  // The form for the name under the pointer. Nothing happens on a word that stands for nothing in this script.
  async #nameAt(view, at, e) {
    e.preventDefault();
    const { doc } = view;
    const found = await this.#ask({ ask: 'binding', id: doc.id, at });
    if (!found || found.error) return;
    const { name, uses, kind, start, end } = found;
    const thing = { kind, script: await this.#app.digests.of(doc.id), start, end };
    const head = el('p', { class: 'soft' }, `${name}  ${kind}, ${plural(uses, 'place')}`);
    const form = nameForm(this.#app.names, thing, hideMenu);
    showMenu(e.clientX, e.clientY, el('div', { class: 'name-menu' }, head, form));
    form.querySelector('.name').focus();
  }

  // --- The view of its own
  draw(box, script) {
    if (box.firstChild !== this.#tab) box.replaceChildren(this.#tab);
    if (script === undefined) return;
    if (this.view.doc?.id === script) this.#mark(this.view, this.view.doc);
    else this.#put(this.view, { script });
    this.#drawBar();
  }
  /** The source map of `c1 deobfuscate`: the script it belongs to, with its readable form beside it. */
  async openReadable(text) {
    await this.open({ script: await this.#readable.open(text) });
  }
  focusSearch() {
    this.#search.focus();
    this.#search.select();
  }
  // The scripts that are open, above the code. The one in sight is closed for its neighbour.
  #drawFiles() {
    // The one that is wanted, which the view may still be waiting for.
    const now = this.view.doc ? (this.#app.state.code ?? this.view.doc.id) : undefined;
    if (now !== undefined && !this.#files.includes(now)) this.#files = [...this.#files, now].slice(-OPEN);
    const nameOf = (id) => codeName(this.#app.sources.find((s) => s.id === id) ?? this.view.doc);
    const close = (id) => {
      const at = this.#files.indexOf(id);
      this.#files = this.#files.filter((other) => other !== id);
      if (id === now) this.open({ script: this.#files[Math.max(0, at - 1)] });
      else this.#drawFiles();
    };
    const tab = (id) => {
      const [name, from] = nameOf(id);
      return el('span', { class: 'pin', 'data-key': `file ${id}` },
        button(name, () => this.open({ script: id }), { title: `${id}  ${name}  ${from}`, 'aria-current': id === now ? 'true' : undefined }),
        button('×', () => close(id), { class: 'plain off', title: 'Close', 'aria-label': `Close ${name}` })); // prettier-ignore
    };
    this.#fileBar.hidden = this.#files.length < 2;
    morphChildren(this.#fileBar, el('div', {}, ...this.#files.map(tab)));
  }
  #layoutChips(view) {
    const { asIs, only } = view.state;
    const chip = (title, on, onclick, about) =>
      el('button', { type: 'button', 'aria-pressed': String(on), title: about, onclick }, title);
    return el(
      'div',
      { class: 'chips', role: 'group' },
      chip(
        'Pretty',
        !asIs,
        () => view.setLayout(false),
        'Laid out: only spaces and line ends are added. The numbers are line:column in the file',
      ),
      chip('As is', asIs, () => view.setLayout(true), 'The text of the file; long lines are cut'),
      !asIs &&
        chip('Recorded only', only, () => view.setOnly(!only), 'Close every function in which nothing was recorded'),
    );
  }
  #drawBar() {
    this.#drawFiles();
    const { view } = this;
    const { doc } = view;
    this.#readable.show(doc?.id);
    const known = this.#app.sources;
    const choose = el(
      'select',
      { class: 'code-script', 'aria-label': 'Script', onchange: (e) => this.open({ script: Number(e.target.value) }) },
      ...known
        .filter((s) => s.kind !== 'wasm' && (s.family === undefined || s.family === s.id || s.id === doc?.id))
        .map((s) =>
          el(
            'option',
            { value: s.id, selected: s.id === doc?.id },
            `${s.id}  ${codeName(s).join('  ')}  ${bytes(s.size ?? 0)}`,
          ),
        ),
    );
    const digest = (doc && this.#app.digests.get(doc.id)) ?? '';
    if (doc && !digest) this.#app.digests.of(doc.id).then((made) => made && this.#drawBar());
    const { now, all } = doc ? view.found : { now: 0, all: 0 };
    const parts = doc
      ? [
          button('◀', () => this.#app.turn(-1), { title: 'Back [', disabled: !this.#app.canTurn(-1) }),
          button('▶', () => this.#app.turn(1), { title: 'Forward ]', disabled: !this.#app.canTurn(1) }),
          choose,
          this.#layoutChips(view),
          this.#search,
          el(
            'span',
            { class: 'soft' },
            this.#search.value && !/^(\d+:\d+|@\d+)$/.test(this.#search.value) ? `${now}/${all}` : '',
          ),
          button('↓', () => view.stepMark(1), { title: 'Next recorded place n' }),
          button('↑', () => view.stepMark(-1), { title: 'Recorded place before p' }),
          el(
            'span',
            { class: 'facts cut soft', title: `${view.facts}   SHA-256 ${digest}` },
            view.facts,
            digest && `   SHA-256 ${digest.slice(0, 12)}`,
          ),
          this.#readable.has(doc.id) &&
            button('Readable', () => this.#readable.toggle(), {
              'aria-pressed': String(this.#readable.isShown),
              title: 'The code that c1 deobfuscate made of it, at the same place',
            }),
          button('Copy', (e) => this.#app.copy(view.copied(), e.target), {
            title: 'Copy the script the way it is shown',
          }),
        ]
      : [choose];
    morphChildren(this.#bar, parts);
  }

  // --- The pane that follows what was chosen
  async follow(who) {
    if (who?.script !== undefined) await this.#put(this.#views.dock, who, false);
    else this.#views.dock.clear(who ? 'Source not recorded' : 'No code behind this');
    this.#dockWho = who;
    this.#drawDock();
  }
  #dockWho = null;
  #drawDock() {
    const { dock } = this.#views;
    const who = this.#dockWho;
    morphChildren(
      this.#dockBar,
      el(
        'div',
        {},
        who && el('b', { class: 'cut' }, `${fnOf(who)} ${spot(who)}`),
        dock.doc && this.#layoutChips(dock),
        el('span', { class: 'facts cut soft' }, dock.doc ? dock.facts : ''),
        dock.doc && button('Open in Code', () => this.open({ script: dock.doc.id, offset: dock.state.here?.[0] ?? 0 })),
        button('×', () => this.#app.setDock(false), { title: 'Close c' }),
      ),
    );
  }

  // --- Small, in the details
  small(who) {
    const view = this.#newView(() => {});
    const box = el('div', { class: 'code-small' }, view.scroller);
    const orders = el(
      'div',
      { class: 'orders' },
      button('Open in Code', () => this.open(who)),
    );
    this.#put(view, who, false).then(() => {
      box.style.setProperty('--lines', view.scroller.style.getPropertyValue('--lines') || 20);
      if (view.doc) view.goTo(placeIn(view.doc, who));
      else orders.remove();
    });
    return [orders, box];
  }
}
