// One body, to be read: laid out with line numbers and folds, as a tree, a table, plain text, bytes or a picture. Where
// a value stands that a browser API gave the page, it is marked, and the mark leads to the reading.
import { factsLine } from './body-facts.js';
import { CodeView } from './code-view.js';
import { hideMenu, placeOf, showMenu } from './column-menu.js';
import { digitsOf, exactJson } from './exact-json.js';
import { isInside, wayTo } from './field-way.js';
import { fileNodes, isOfFile } from './file-view.js';
import { bytes, count, el, plural } from './format.js';
import { findPath, pathAt, readPath, sayPath } from './json-text.js';
import { Places } from './places.js';
import { markedText } from './rows-in-sight.js';
import { bytesDrawn, withAddresses } from './syntax.js';
import { watchSize } from './watch-size.js';

const LETTER = 7.05; // Pixels of a letter of code, about
const GUTTER = 104; // Pixels of the line numbers, the fold, the edges and a mark that is cut
const MOST = 300; // Members of one bracket in the tree
const PART = { upload: 'sent', body: 'got' }; // As src/request-fields.js names the halves
const LONG = 400; // Letters of a value in the tree

const chosen = new Map(); // Which half and first form -> the form that was chosen last
const isPlain = (e) => e.how === 'as it is';
// How the value was changed on the way, and how sure it is that it is the same one.
const allOf = (e) => `${e.name}${isPlain(e) ? '' : `, ${e.how}`}${e.sure ? '' : ', could be here by accident'}`;

// One mark for a value: the reading that explains it best, or the two that make it up together, and how many more had
// the same content.
function noteOf(events, main = 1) {
  const [first, ...more] = events.slice(0, main);
  const [of] = first.name.split('.');
  const names = [first.name, ...more.map((e) => (e.name.startsWith(`${of}.`) ? e.name.slice(of.length + 1) : e.name))];
  const left = events.length - main;
  const sure = events.slice(0, main).every((e) => e.sure) ? '' : ' ?';
  return { text: `${names.join(', ')}${sure}${left ? ` +${left}` : ''}`, title: events.map(allOf).join('\n') };
}
// Goes to the reading, or lists them when there are several.
function follow(events, open, press) {
  if (events.length === 1) {
    open(events[0].from);
    return;
  }
  const menu = document.getElementById('menu');
  const row = (e) => {
    const go = () => {
      menu.hidden = true;
      open(e.from);
    };
    return el('button', { type: 'button', class: 'plain', title: allOf(e), onclick: go }, e.name);
  };
  const { x, y } = placeOf(press);
  showMenu(x, y, ...events.map(row));
}
export const note = ({ events, main }, open) => {
  if (!events?.length) return undefined;
  const { text, title } = noteOf(events, main);
  const more = { type: 'button', class: 'note', 'data-kind': 'take', title };
  return el('button', { ...more, onclick: (e) => follow(events, open, e) }, text);
};

const ROLES = { string: 'string', number: 'number', boolean: 'constant', object: 'constant' }; // The object is null
const shownValue = (value) => {
  const text = JSON.stringify(value);
  return text.length > LONG ? `${text.slice(0, LONG)}…` : text;
};
const readIn = (marks, way) => {
  const outside = wayTo(way);
  return [...marks.keys()].filter((key) => isInside(key, outside)).length;
};
function treeOf(value, { path, marks, open, hover, depth = 0 }) {
  const isList = Array.isArray(value);
  const members = Object.entries(value);
  const row = ([key, inner]) => {
    const way = [...path, isList ? Number(key) : key];
    const own = marks.get(wayTo(way));
    const name = el('span', { class: 'name' }, el('span', { class: 'is-name' }, key), ': ');
    const more = { onpointerenter: () => hover(way, own) };
    const digits = digitsOf(inner);
    if (!inner || typeof inner !== 'object' || digits !== undefined)
      return el(
        'div',
        { class: 'leaf', ...more },
        name,
        el('span', {}, ...withAddresses(shownValue(inner), digits === undefined ? ROLES[typeof inner] : 'number')),
        note(own ?? {}, open),
      );
    const size = Object.keys(inner).length;
    const read = readIn(marks, way);
    const about = Array.isArray(inner) ? `[${count(size)}]` : `{${count(size)}}`;
    const inside = el('div', { class: 'tree' });
    const fill = () => {
      if (!inside.childElementCount)
        inside.append(...treeOf(inner, { path: way, marks, open, hover, depth: depth + 1 }));
    };
    const node = el('details', { class: 'branch', open: depth < 1 && size <= MOST }, el('summary', more, name, el('span', { class: 'soft' }, about), read > 0 && el('span', { class: 'read', title: `${plural(read, 'value')} from browser APIs in it` }, count(read))), inside); // prettier-ignore
    if (node.open) fill();
    node.ontoggle = () => node.open && fill();
    return node;
  };
  const left = members.length - MOST;
  return [
    ...members.slice(0, MOST).map(row),
    ...(left > 0 ? [el('div', { class: 'leaf soft' }, `${count(left)} more`)] : []),
  ];
}

export class BodyView {
  #app;
  #ask; // (as, wide, isMarked) -> what src/body-forms.js gives
  #half;
  #open;
  #body = null;
  #code = null;
  #wide = 0; // Letters of a line that were asked for
  #reads = 0;
  #pressed; // The last click, which says where a list opens
  #box = el('div', { class: 'body-box' });
  #facts = el('div', { class: 'body-facts soft' });
  #foot = el('div', { class: 'body-foot soft' });
  #forms = el('select', { 'aria-label': 'Form of the body' });
  #count = el('span', { class: 'soft' });
  #whole = el('button', { type: 'button', class: 'plain whole-body', hidden: true });
  #find = el('input', {
    type: 'search',
    class: 'code-find',
    placeholder: 'text  /re/  $.path',
    title: 'Text, /regular expression/ or a path such as $.context.userAgent. Enter and Shift+Enter go on and back',
    'aria-label': 'Find in body',
    autocomplete: 'off',
    spellcheck: 'false',
  });

  // forms: where the choice of the form stands, if not in the line above the body.
  constructor({ app, ask, half, open, forms }) {
    this.#app = app;
    this.#ask = ask;
    this.#half = half;
    this.#open = open;
    const copy = el('button', { type: 'button', class: 'plain', title: 'Copy the body in this form', onclick: (e) => app.copy(this.#copied(), e.target) }, 'Copy'); // prettier-ignore
    const apart = el('button', { type: 'button', class: 'plain', title: 'Take the marked text or the whole body apart in Bytes', onclick: () => this.#takeApart(app) }, 'Bytes'); // prettier-ignore
    const bar = el('div', { class: 'body-bar' }, this.#find, this.#count, this.#facts, apart, copy);
    if (forms) forms.replaceChildren(this.#forms);
    else bar.prepend(this.#forms);
    this.#whole.onclick = () => this.#showAll();
    this.node = el('div', { class: 'body-view' }, bar, this.#box, this.#whole, this.#foot);
    this.#box.addEventListener('click', (e) => (this.#pressed = e), true);
    this.#forms.onchange = () => {
      chosen.set(this.#key, this.#forms.value);
      this.#read(this.#forms.value);
    };
    this.#find.oninput = () => this.#look();
    this.#find.onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      this.#code?.step(e.shiftKey ? -1 : 1);
      this.#comeAlong();
      this.#counted();
    };
    // Lines are as long as the pane is wide, so nothing is read before it is in the page and its tab is open.
    watchSize(this.#box, () => {
      if (!this.#box.clientWidth) return;
      this.#measure();
      if (!this.#reads) this.#read();
      else if (this.#body?.text !== undefined && Math.abs(this.#room() - this.#wide) > 3) this.#read(this.#body.as);
    });
  }
  get #key() {
    return `${this.#half} ${this.#body.forms[0]}`;
  }
  #room() {
    return Math.max(30, Math.floor((this.#box.clientWidth - GUTTER) / LETTER));
  }

  async #read(as) {
    const wide = this.#room();
    const isFirst = !this.#body;
    const mine = ++this.#reads;
    this.#wide = wide;
    const body = await this.#ask(as, wide);
    if (mine !== this.#reads) return; // Another form or width was asked for since
    if (body.error) {
      this.#box.replaceChildren(el('p', { class: 'soft' }, body.error));
      return;
    }
    this.#body = { ...body };
    this.#facts.replaceChildren(...factsLine(body.facts, this.#half === 'upload'));
    const last = chosen.get(this.#key);
    // Drawn before anybody saw it, so nothing jumps.
    if (isFirst && last && last !== body.as && body.forms.includes(last)) {
      this.#read(last);
      return;
    }
    this.#draw();
    if (this.#half !== 'upload' || body.file) return;
    // What the page had read is compared with the body, which takes a moment the first time.
    const shown = this.#body;
    const marked = await this.#ask(body.as, wide, true);
    if (this.#body !== shown || marked.error) return;
    Object.assign(shown, { sites: marked.sites, fields: marked.fields });
    if (this.#code) this.#mark();
    else this.#box.replaceChildren(...this.#contents());
    this.#say();
  }

  #draw() {
    const { as, forms, text } = this.#body;
    this.#forms.replaceChildren(...forms.map((f) => el('option', { value: f, selected: f === as }, f)));
    this.#code = null;
    this.#find.hidden = text === undefined || as === 'Tree';
    this.#say();
    this.#box.classList.remove('whole');
    this.#box.replaceChildren(...this.#contents());
    this.#measure();
    if (this.#find.value) this.#look();
    this.#counted();
  }
  #contents() {
    const { as, text, layout, sites, fields, hex } = this.#body;
    if (as === 'Hex') return [el('pre', { class: 'dump' }, ...bytesDrawn(hex))];
    if (isOfFile(as)) {
      const mine = this.#body;
      return fileNodes(mine, (what) => this.#body === mine && this.#say(what));
    }
    if (as === 'Form')
      return [
        el(
          'dl',
          {},
          ...fields.flatMap((f) => [
            el('dt', {}, el('span', { class: 'is-name' }, f.name)),
            el('dd', {}, ...withAddresses(f.value, 'string'), note(f, this.#open)),
          ]),
        ),
      ];
    if (as === 'Tree') {
      const marks = new Map(sites.map((s) => [wayTo(pathAt(text, layout.tokens, s.at)), s]));
      const hover = (path, site) => this.#say(sayPath(path), site?.events);
      try {
        return [
          el(
            'div',
            { class: 'tree whole-tree' },
            ...treeOf(exactJson(text), { path: [], marks, open: this.#open, hover }),
          ),
        ];
      } catch {
        return [el('p', { class: 'soft' }, 'cut in the middle, so there is no tree')];
      }
    }
    return [this.#lines()];
  }
  #lines() {
    const { text, layout } = this.#body;
    const view = new CodeView({
      moved: () => {},
      event: this.#open,
      site: (site) => site && follow(site.readings, this.#open, this.#pressed),
      resultOf: () => '',
      hover: (at) => this.#pointed(at),
      menu: (at, e) => this.#menuAt(at, e),
      isInPage: true,
    });
    view.show({ id: 0, text, layout, places: new Places(text) });
    view.scroller.classList.toggle('wide', this.#body.as === 'Code');
    this.#code = view;
    this.#mark();
    return view.scroller;
  }
  #mark() {
    const site = (s) => ({ ...s, readings: s.events, events: [{ kind: 'take' }], note: noteOf(s.events, s.main) });
    const sites = this.#body.sites.map(site);
    this.#code.setMarks({ sites, calls: [], functions: [] });
  }

  // In a narrow window the page scrolls and the body does not, so a long one is cut until somebody asks for all of it.
  get #isInPage() {
    return getComputedStyle(this.#box).overflowY === 'hidden' || this.#box.classList.contains('whole');
  }
  #measure() {
    const { scrollHeight, clientHeight } = this.#box;
    this.#whole.hidden = !this.#isInPage || scrollHeight <= clientHeight + 1;
    const lines = this.#body?.layout?.pretty.size;
    this.#whole.textContent = lines ? `Show all ${count(lines)} lines` : 'Show all';
  }
  #showAll() {
    this.#box.classList.add('whole');
    this.#measure();
  }
  // To what was searched for, where the page has to scroll to it.
  #comeAlong() {
    if (!this.#code || !this.#isInPage) return;
    this.#showAll();
    const around = this.node.closest('#detail');
    const top = this.#code.scroller.getBoundingClientRect().top + this.#code.chosenTop;
    if (top < 60 || top > innerHeight - 60) around.scrollTop += top - innerHeight / 3;
  }

  // Code has tokens as well, but no paths.
  get #hasPaths() {
    return this.#body.as !== 'Code' && !!this.#body.layout?.tokens.size;
  }
  // What stands under the pointer: its path, and the reading it came from.
  #pointed(at) {
    const { text, layout, sites } = this.#body;
    const site = sites.find((s) => s.at <= at && at < s.end);
    this.#say(this.#hasPaths ? sayPath(pathAt(text, layout.tokens, at)) : `offset ${at}`, site?.events);
  }
  // A value of a JSON body can be a column of the table of all requests.
  #menuAt(at, e) {
    const { text, layout } = this.#body;
    if (!this.#hasPaths || !PART[this.#half]) return;
    const path = pathAt(text, layout.tokens, at);
    if (!path.length) return;
    e.preventDefault();
    const field = `${PART[this.#half]}:${sayPath(path)}`;
    const add = () => {
      hideMenu();
      if (this.#app.requestColumns.add(field)) this.#app.set({});
    };
    showMenu(e.clientX, e.clientY, el('button', { type: 'button', class: 'plain', onclick: add }, `Column ${field}`));
  }
  #say(what, events) {
    const { size, cut, sites = [], fields = [] } = this.#body;
    const read = sites.length + fields.filter((f) => f.events).length;
    const facts = [bytes(size), cut && 'cut', read && `${plural(read, 'value')} from browser APIs`]
      .filter(Boolean)
      .join('  ');
    const from = events?.length ? `  ← ${events.map(allOf).join('; ')}` : '';
    this.#foot.replaceChildren(el('span', { class: 'cut' }, el('strong', {}, what ?? ''), from), el('span', {}, facts));
  }

  #look() {
    const { text, layout } = this.#body;
    const { value } = this.#find;
    const isPath = value.startsWith('$') && this.#hasPaths;
    const path = isPath && readPath(value);
    const place = path && findPath(text, layout.tokens, path);
    if (place) this.#code?.goTo(place.at, { size: Math.min(place.end - place.at, LONG) });
    if (!isPath) this.#code?.find(value);
    if (value && (place || this.#code?.found.all)) this.#comeAlong();
    this.#find.classList.toggle('bad', !!isPath && !place);
    this.#counted();
  }
  #counted() {
    const { now, all } = this.#code?.found ?? {};
    this.#count.textContent =
      this.#find.value && !this.#find.value.startsWith('$') && all !== undefined ? `${now}/${all}` : '';
  }
  #takeApart(app) {
    const marked = getSelection();
    const isHere = marked.rangeCount && this.#box.contains(marked.getRangeAt(0).commonAncestorContainer);
    const { text } = this.#body;
    const chosen = isHere ? markedText() : '';
    app.takeApart(chosen || (text ?? this.#hex), !chosen && text === undefined);
  }
  get #hex() {
    return this.#body.hex ?? this.#body.bytes?.toHex() ?? '';
  }
  #copied() {
    const { as, text, fields } = this.#body;
    if (as === 'Form') return fields.map((f) => `${f.name}\t${f.value}`).join('\n');
    if (as === 'Hex' || text === undefined) return this.#hex;
    return as === 'Text' ? text : (this.#code?.copied() ?? text);
  }
}
