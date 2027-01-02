// Code to read: laid out, with folds, search, and marks where something was recorded. Only the lines in sight exist, so
// a script of megabytes scrolls like a short one. A place is always a place in the file.
import { CONTINUED, INDENT, lineAt, piecesOf, textOf, textOfLine } from './code-layout.js';
import { lineOf, within, wordAt } from './code-line.js';
import { bytes, count, el } from './format.js';
import { fillRows, hasMarked } from './rows-in-sight.js';
import { watchSize } from './watch-size.js';

const ROW = 18;
const NOTHING = { sites: [], calls: [], functions: [] };
const HITS = 100_000; // Places of a search that are kept
const LETTER = 6.7; // Pixels, about

export class CodeView {
  #doc = null; // { id, url, text, layout, places, copies }
  #marks = NOTHING;
  #rows = []; // The lines that no fold hides
  #state = this.#fresh();
  #widest = 0; // Pixels of the longest line that was drawn
  #on;

  // on: { menu(offset, event) for a press with the right button,
  // event(id), xref(function key), follow(function), site(site, call), resultOf(id), moved(), hover(offset),
  // isInPage }. With `isInPage` it can be higher than the window and something around it scrolls.
  constructor(on) {
    this.#on = on;
    this.rows = el('div', { class: 'lines' });
    this.scroller = el('div', { class: 'code-scroll', tabindex: 0 }, this.rows);
    this.scroller.onscroll = () => this.#fill();
    this.scroller.onclick = (e) => this.#pressed(e);
    if (on.hover) this.scroller.onpointermove = (e) => this.#over(e);
    if (on.menu)
      this.scroller.oncontextmenu = (e) => {
        const at = this.#offsetAt(e);
        if (at !== undefined && getSelection().isCollapsed) on.menu(at, e);
      };
    if (on.isInPage) this.#followPage();
    watchSize(this.scroller, () => this.#fill());
  }
  #followPage() {
    let wasThere = false;
    const scrolled = ({ target }) => {
      const { isConnected } = this.scroller;
      if (wasThere && !isConnected) document.removeEventListener('scroll', scrolled, true);
      wasThere ||= isConnected;
      if (target !== this.scroller && target.contains(this.scroller)) this.#fill();
    };
    document.addEventListener('scroll', scrolled, true);
  }
  // Where the chosen line is, in pixels from the first one.
  get chosenTop() {
    return this.#rowOf(this.#state.chosen) * ROW;
  }
  #fresh() {
    return {
      asIs: false,
      closed: new Set(),
      chosen: -1,
      pressed: undefined,
      here: null,
      query: '',
      hits: [],
      hitSize: 0,
      hit: -1,
      only: false,
      given: [],
    };
  }

  get doc() {
    return this.#doc;
  }
  get state() {
    return this.#state;
  }
  get marks() {
    return this.#marks;
  }
  get #lines() {
    return this.#state.asIs ? this.#doc.layout.raw : this.#doc.layout.pretty;
  }
  // Where the reader is, to come back to.
  get place() {
    if (!this.#doc) return undefined;
    const { scrollTop, scrollLeft } = this.scroller;
    return {
      id: this.#doc.id,
      at: this.#state.here?.[0] ?? this.#state.pressed ?? this.#place().at,
      height: { top: scrollTop, left: scrollLeft, rows: this.#rows.length },
    };
  }

  // The character that was chosen last, by a press or by going there.
  get chosenAt() {
    return this.#state.pressed ?? this.#lines?.at[this.#state.chosen];
  }

  // Shows a script, at a character when one is given. height: that of a place, which holds as long as the same
  // functions are folded.
  show(doc, at, height) {
    if (this.#doc !== doc) {
      const same = this.#doc?.id === doc.id;
      this.#doc = doc;
      if (!same) {
        this.#state = { ...this.#fresh(), asIs: !doc.layout.packed };
        this.#marks = NOTHING;
      }
      this.#arrange();
      this.scroller.scrollTo(0, 0);
    }
    if (at !== undefined) this.goTo(at);
    else this.#fill();
    if (height?.rows === this.#rows.length) this.scroller.scrollTo(height.left, height.top);
  }
  clear(why = '') {
    this.#doc = null;
    this.#marks = NOTHING;
    this.#rows = [];
    this.rows.style.height = '';
    this.rows.replaceChildren(el('div', { class: 'none soft' }, why));
    this.#on.moved();
  }
  #place() {
    return {
      doc: this.#doc,
      at: this.#state.here?.[0] ?? this.#lines.at[this.#rows[Math.floor(this.scroller.scrollTop / ROW)]] ?? 0,
    };
  }
  // Names that somebody gave, over those of the file: [{ at, end, name, title, isShort }] in their order.
  setNames(given) {
    this.#state.given = given;
    this.#fill();
  }
  setMarks(marks) {
    this.#marks = marks;
    if (this.#state.only) this.#foldUnmarked();
    this.#arrange();
  }
  setLayout(asIs) {
    const { at } = this.#place();
    Object.assign(this.#state, { asIs, closed: new Set(), only: false });
    this.#arrange();
    this.goTo(at);
  }
  // Closes every function in which nothing was recorded.
  setOnly(only) {
    const { at } = this.#place();
    Object.assign(this.#state, { only, closed: new Set() });
    if (only) this.#foldUnmarked();
    this.#arrange();
    this.goTo(at, { open: false });
  }
  #foldUnmarked() {
    const { tokens, pretty } = this.#doc.layout;
    const { closed } = this.#state;
    for (const f of tokens.functions) {
      if (f.isShort) continue; // The fold of its line can belong to another one
      const end = tokens.ends[f.close];
      if (within(this.#marks.sites, f.at, end).length || within(this.#marks.calls, f.at, end).length) continue;
      const line = lineAt(pretty, tokens.starts[f.open]);
      if (pretty.fold[line]) closed.add(line);
    }
  }

  // --- Lines in sight
  #arrange() {
    const { size, fold, step = INDENT } = this.#lines;
    const { closed } = this.#state;
    const rows = [];
    for (let n = 0; n < size; n++) {
      rows.push(n);
      if (closed.has(n)) n = fold[n] - 1;
    }
    this.#rows = rows;
    this.rows.style.height = `${rows.length * ROW}px`;
    this.rows.style.minWidth = '';
    this.#widest = 0;
    this.scroller.style.setProperty('--lines', rows.length);
    this.scroller.style.setProperty('--step', `${step}ch`);
    this.#fill();
  }
  #fill() {
    if (!this.#doc || !this.scroller.isConnected) return;
    const { scrollTop, clientHeight } = this.scroller;
    // Only what can be higher than the window leaves out what is beyond its edges. A small box below the edge would
    // stay empty when it is scrolled to, because nothing draws it again.
    const { top } = this.scroller.getBoundingClientRect();
    const above = this.#on.isInPage ? Math.max(0, -top) : 0;
    const high = this.#on.isInPage ? Math.max(0, Math.min(clientHeight, innerHeight - top) - above) : clientHeight;
    const first = Math.max(0, Math.floor((scrollTop + above) / ROW) - 4);
    const rows = this.#rows;
    const to = Math.min(rows.length, first + Math.ceil(high / ROW) + 8);
    const make = (n) => {
      const node = lineOf(this.#doc, rows[n], this.#state, this.#marks, this.#on);
      node.style.top = `${n * ROW}px`;
      return node;
    };
    fillRows(this.rows, {
      ...{ list: rows, count: rows.length, from: Math.min(first, to), to, make },
      textsOf: (n) => [textOfLine(this.#doc.text, this.#doc.layout, rows[n], this.#state)],
      partsOf: (node) => [node.querySelector('.text')],
    });
    this.#widen();
  }
  // Every line is as wide as the widest seen so far. The number of a line only stays at the edge as far as the line
  // goes.
  #widen() {
    const widest = Math.max(this.#widest, ...[...this.rows.children].map((row) => row.offsetWidth));
    if (widest === this.#widest) return;
    this.#widest = widest;
    this.rows.style.minWidth = `max(100%, ${widest}px)`;
  }
  // The row a line is in; one inside a fold is where the fold is.
  #rowOf(line) {
    let [low, high] = [0, this.#rows.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.#rows[middle] <= line) low = middle;
      else high = middle - 1;
    }
    return low;
  }
  #unfold(line) {
    const { closed } = this.#state;
    const { fold } = this.#lines;
    const over = [...closed].filter((n) => n < line && fold[n] > line);
    for (const n of over) closed.delete(n);
    if (over.length) this.#arrange();
  }

  // To a character of the file. The word there is marked.
  goTo(at, { open = true, size = wordAt(this.#doc.text, at) } = {}) {
    const line = lineAt(this.#lines, at);
    if (open) this.#unfold(line);
    Object.assign(this.#state, { chosen: line, here: [at, at + size], pressed: at });
    const top = this.#rowOf(line) * ROW;
    const { scrollTop, clientHeight } = this.scroller;
    if (top < scrollTop + 2 * ROW || top > scrollTop + clientHeight - 4 * ROW)
      this.scroller.scrollTop = Math.max(0, top - clientHeight / 3);
    this.#fill();
    this.#sideways(line, at);
    this.#on.moved();
  }
  #sideways(line, at) {
    const letters = at - this.#lines.at[line] + (this.#lines.indent[line] % 65535) * 2;
    const x = letters * LETTER;
    const { scrollLeft, clientWidth } = this.scroller;
    if (x < scrollLeft || x > scrollLeft + clientWidth - 160)
      this.scroller.scrollLeft = x < clientWidth - 200 ? 0 : x - clientWidth / 2;
  }

  // --- Search. `12:340` goes to a line and column, `@5000` to a character, /…/ is a regular expression.
  find(query) {
    const state = this.#state;
    state.query = query;
    Object.assign(state, { hits: [], hit: -1, hitSize: 0 });
    const place = /^(\d+):(\d+)$/.exec(query);
    const at = place
      ? this.#doc.places.offsetOf({ line: Number(place[1]), column: Number(place[2]) })
      : /^@(\d+)$/.exec(query)?.[1];
    if (at !== undefined && Number(at) <= this.#doc.text.length) {
      this.goTo(Number(at));
      return;
    }
    if (query && !place) state.hits = this.#withGiven(query, this.#hits(query));
    state.hitSize = state.hits.reduce((n, h) => Math.max(n, h.end - h.at), 0);
    if (state.hits.length) this.step(0);
    else this.#fill();
    this.#on.moved();
  }
  #hits(query) {
    const { text } = this.#doc;
    const pattern = /^\/(.+)\/$/s.exec(query)?.[1];
    let re;
    try {
      re = new RegExp(
        pattern ?? query.replaceAll(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'),
        /[A-Z]/.test(query) || pattern ? 'g' : 'gi',
      );
    } catch {
      return []; // Half typed
    }
    const out = [];
    for (const m of text.matchAll(re)) {
      if (m[0]) out.push({ at: m.index, end: m.index + m[0].length });
      if (out.length >= HITS) break;
    }
    return out;
  }
  // A name somebody gave is found as well, although it is not in the text.
  #withGiven(query, hits) {
    const words = query.toLowerCase();
    const found = this.#state.given.filter((g) => g.name.toLowerCase().includes(words));
    if (!found.length) return hits;
    const known = new Set(hits.map((h) => h.at));
    return [...hits, ...found.filter((g) => !known.has(g.at))].sort((a, b) => a.at - b.at);
  }
  // To the next hit, or with 0 to the first one from here on.
  step(by) {
    const { hits, hit, here } = this.#state;
    if (!hits.length) return;
    const now = hits.findIndex((h) => h.at === hit);
    const near = hits.findIndex((h) => h.at >= (here?.[0] ?? 0));
    const next = now < 0 ? hits[Math.max(0, near)] : hits[(now + by + hits.length) % hits.length];
    this.#state.hit = next.at;
    this.goTo(next.at, { size: next.end - next.at });
  }
  get found() {
    const { hits, hit } = this.#state;
    return { now: hits.findIndex((h) => h.at === hit) + 1, all: hits.length };
  }
  // To the next place where something was recorded.
  stepMark(by) {
    const { sites } = this.#marks;
    const at = this.#state.here?.[0] ?? -1;
    const next = by > 0 ? sites.find((s) => s.at > at) : sites.findLast((s) => s.at < at);
    if (next) this.goTo(next.at);
  }

  // --- The character under the pointer
  #over(e) {
    const at = this.#offsetAt(e);
    if (at !== undefined) this.#on.hover(at);
  }
  #offsetAt({ clientX, clientY, target }) {
    const node = target.closest?.('.line');
    const spot = document.caretPositionFromPoint(clientX, clientY);
    const code = node?.querySelector('.text');
    if (!code?.contains(spot?.offsetNode)) return undefined;
    const range = document.createRange();
    range.setStart(code, 0);
    range.setEnd(spot.offsetNode, spot.offset);
    const line = Number(node.dataset.line);
    const indent = this.#lines.indent[line];
    let left = String(range).length - (indent === CONTINUED ? 0 : indent * INDENT);
    let at = this.#lines.at[line];
    for (const piece of piecesOf(this.#doc.text, this.#doc.layout, line, this.#state)) {
      // A given name is longer or shorter than what the file has there.
      const given = piece.added ? [] : within(this.#state.given, piece.at, piece.at + piece.text.length);
      let more = 0;
      for (const g of given) {
        const long = g.end - g.at;
        const shown = g.name.length + (g.isShort ? long + 2 : 0);
        const from = g.at - piece.at + more;
        if (left >= from && left < from + shown) return g.at;
        if (left >= from) more += shown - long;
      }
      if (!piece.added) at = piece.at + Math.max(0, Math.min(left - more, piece.text.length - 1));
      left -= piece.text.length + given.reduce((n, g) => n + g.name.length + (g.isShort ? 2 : g.at - g.end), 0);
      if (left < 0) break;
    }
    return at;
  }

  // --- What was pressed
  #pressed(e) {
    if (hasMarked(e)) return;
    const line = Number(e.target.closest('.line')?.dataset.line ?? -1);
    const { turn } = e.target.closest('[data-turn]')?.dataset ?? {};
    const {
      id,
      call,
      function: key,
      at,
    } = e.target.closest('[data-id], [data-call], [data-function], [data-at]')?.dataset ?? {};
    if (line < 0) return;
    if (turn !== undefined) {
      const { closed } = this.#state;
      if (!closed.delete(Number(turn))) closed.add(Number(turn));
      this.#arrange();
      return;
    }
    Object.assign(this.#state, { chosen: line, pressed: this.#offsetAt(e) });
    if (at !== undefined) this.#state.here = [Number(at), Number(at) + wordAt(this.#doc.text, Number(at))];
    this.#fill();
    this.#on.moved();
    const sites = (list) => list.find((s) => s.at === Number(at));
    if (id) this.#on.event(Number(id));
    else if (key) this.#on.xref(key);
    else if (call) this.#on.follow(sites(this.#marks.calls).to.find((c) => c.key === call).who);
    else if (at !== undefined) this.#on.site(sites(this.#marks.sites), sites(this.#marks.calls));
  }

  // --- What is told about it
  // The innermost function around the chosen line.
  get around() {
    if (!this.#doc) return undefined;
    const { tokens } = this.#doc.layout;
    const at = this.#state.here?.[0] ?? this.#lines.at[this.#state.chosen];
    if (at === undefined) return undefined;
    const f = tokens.functions.findLast((g) => g.at <= at && tokens.ends[g.close] > at);
    return f && { name: f.name, from: f.at, to: tokens.ends[f.close] };
  }
  get facts() {
    const { text, layout, places, copies } = this.#doc;
    const { around } = this;
    const spot = (at) => Object.values(places.placeOf(at)).join(':');
    return [
      around &&
        `${around.name || '(anonymous)'} ${spot(around.from)}–${spot(around.to)}  offsets ${around.from}–${around.to}`,
      `${bytes(text.length)}  ${count(this.#lines.size)} lines  ${count(layout.tokens.functions.length)} functions  ${count(this.#marks.sites.length)} call sites${copies > 1 ? `  ${copies} copies` : ''}`,
      layout.tokens.broken !== undefined && `brackets do not match from ${spot(layout.tokens.broken)}`,
    ]
      .filter(Boolean)
      .join('   ');
  }
  // As it is shown, or as the file has it.
  copied() {
    const { text, layout } = this.#doc;
    return this.#state.asIs ? text : textOf(text, layout);
  }
}
