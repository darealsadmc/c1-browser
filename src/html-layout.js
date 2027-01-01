// A page laid out for reading, in the shape of src/code-layout.js: a line for each element that stands by itself, its
// contents further in, and its scripts and styles laid out as such. It only decides where lines begin on the screen. It
// says nothing about the page the browser made of it, and no answer is worked out from it.
import { CONTINUED, layoutOf, linesAsTheyAre, ringsOf } from './code-layout.js';
import { cssLayout } from './css-layout.js';
import { jsonLayout } from './json-text.js';
import { lineStarts } from './places.js';
import { KIND } from './tokens.js';

// What a token is part of, in `parts`. What KIND says is not enough here: `b (c)` in a text is no call.
export const PART = { script: 0, style: 1, json: 2, tag: 3, text: 4 };

const wordsOf = (text) => new Set(text.split(' '));
const VOID = wordsOf('area base br col embed hr img input link meta param source track wbr');
const INLINE = wordsOf(
  'a abbr b bdi bdo br cite code data del dfn em font i img input ins kbd label mark output q s samp small span strong ' +
    'sub sup time tt u var wbr',
);
const TALL = wordsOf('html head body');
// What ends where the next one begins, although nothing closes it.
const ENDED_BY = { li: 'li', dt: 'dt dd', dd: 'dt dd', tr: 'td th tr', td: 'td th', th: 'td th', option: 'option' };
const ENDS = new Map(Object.entries(ENDED_BY).map(([name, ended]) => [name, wordsOf(ended)]));
const AS_WRITTEN = wordsOf('pre textarea');

const WIDE = 100; // Letters of a line, where there is a space to part it
const LONG = 400; // Letters of a token on one line. An address can hold a whole picture
const DEEPEST = 200; // Steps a line is moved in

const TAG = /<(\/?)([a-z][^\s/>]*)/iy;
const ATTRIBUTE = /(\s*)(?:(\/?>)|([^\s=>/]+)|(=)(\s*)("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)|(\/))/y;
const at = (pattern, text, from) => {
  pattern.lastIndex = from;
  return pattern.exec(text);
};
const indexOr = (text, what, from) => {
  const found = text.indexOf(what, from);
  return found < 0 ? text.length : found + what.length;
};

class Page {
  #text;
  starts = [];
  ends = [];
  kinds = [];
  spaces = [];
  mates = [];
  parts = [];
  flags = [];
  functions = [];
  before = []; // Whether a token begins a line
  after = []; // Whether the one after it does
  deeper = new Map(); // Token -> how much further in everything from there on is
  inner = new Map(); // Token -> the lines of a script or style that begins with it
  #open = []; // Elements: { name, first, isTall, isTop }
  #count = new Map(); // Name -> how many of them are open
  #wide = [0]; // Letters up to each token
  #gap = 0; // Whether there are spaces before the next token

  constructor(text) {
    this.#text = text;
    this.#read();
    while (this.#open.length) this.#close(this.#open.pop(), this.size);
  }
  get size() {
    return this.starts.length;
  }
  #add(from, to, kind, part) {
    const n = this.size;
    this.starts.push(from);
    this.ends.push(to);
    this.kinds.push(kind);
    this.parts.push(part);
    this.spaces.push(this.#gap);
    this.#wide.push(this.#wide[n] + to - from + this.#gap);
    this.mates.push(-1);
    this.flags.push(0);
    this.before.push(0);
    this.after.push(0);
    this.#gap = 0;
    return n;
  }

  #read() {
    const text = this.#text;
    let from = 0;
    while (from < text.length) {
      const next = text.indexOf('<', from);
      const to = next < 0 ? text.length : next;
      this.#words(from, to);
      from = to === text.length ? to : this.#sign(to);
    }
  }
  // What begins with `<`. Gives where it ends.
  #sign(from) {
    const text = this.#text;
    if (/^<[!?]/.test(text.slice(from, from + 2))) {
      const end = indexOr(text, text.startsWith('<!--', from) ? '-->' : '>', from);
      const n = this.#add(from, end, KIND.comment, PART.tag);
      if (!text.startsWith('<!--', from) || /[\r\n]/.test(text.slice(from, end)))
        [this.before[n], this.after[n]] = [1, 1];
      return end;
    }
    const found = at(TAG, text, from);
    if (!found) {
      this.#add(from, from + 1, KIND.name, PART.text);
      return from + 1;
    }
    const name = found[2].toLowerCase();
    return found[1] ? this.#endTag(from, found[0].length, name) : this.#startTag(from, found[0].length, name);
  }
  #words(from, to) {
    const text = this.#text;
    if (from >= to) return;
    if (AS_WRITTEN.has(this.#open.at(-1)?.name)) {
      this.#add(from, to, KIND.name, PART.text);
      return;
    }
    for (const m of text.slice(from, to).matchAll(/\s+|\S+/g)) {
      if (/\s/.test(m[0][0])) this.#gap = 1;
      else this.#add(from + m.index, from + m.index + m[0].length, KIND.name, PART.text);
    }
  }
  // The name and what stands in a tag. Gives { first, end, isClosed }.
  #tag(from, long, name) {
    const first = this.#add(from, from + long - name.length, KIND.sign, PART.tag);
    this.#add(from + long - name.length, from + long, KIND.keyword, PART.tag);
    let end = from + long;
    for (let m = at(ATTRIBUTE, this.#text, end); m; m = at(ATTRIBUTE, this.#text, end)) {
      const [whole, blank, close, word, is, , value, stroke] = m;
      const begin = end + blank.length;
      if (blank && !close) this.#gap = 1;
      end += whole.length;
      if (close || stroke) this.#add(begin, end, KIND.sign, PART.tag);
      if (close) return { first, end, isClosed: close === '/>' };
      if (word) this.#add(begin, end, KIND.name, PART.tag);
      if (!is) continue;
      this.#add(begin, begin + 1, KIND.sign, PART.tag);
      if (value) this.#add(end - value.length, end, KIND.string, PART.tag);
    }
    return { first, end: this.#text.length, isClosed: false };
  }

  #startTag(from, long, name) {
    const ended = ENDS.get(name);
    while (ended?.has(this.#open.at(-1)?.name)) this.#close(this.#open.pop(), this.size);
    if (!INLINE.has(name) && this.#open.at(-1)?.name === 'p') this.#close(this.#open.pop(), this.size);
    const { first, end, isClosed } = this.#tag(from, long, name);
    const element = { name, first, top: this.size, isTall: TALL.has(name), isBlock: !INLINE.has(name) };
    if (VOID.has(name) || isClosed) {
      this.#close(element, this.size, false);
      if (name === 'br') this.after[this.size - 1] = 1;
      return end;
    }
    this.#open.push(element);
    this.#count.set(name, (this.#count.get(name) ?? 0) + 1);
    return name === 'script' || name === 'style' ? this.#code(first, end, name) : end;
  }
  #endTag(from, long, name) {
    if (!this.#count.get(name)) return this.#tag(from, long, name).end; // Closes nothing
    while (this.#open.at(-1).name !== name) this.#close(this.#open.pop(), this.size);
    const { first, end } = this.#tag(from, long, name);
    const element = this.#open.pop();
    [this.mates[element.first], this.mates[first]] = [first, element.first];
    this.#close(element, first);
    return end;
  }
  // An element is complete: what is inside goes up to the token `to`.
  #close(element, to, isOpen = true) {
    const { first, top, name, isBlock } = element;
    if (isOpen) this.#count.set(name, this.#count.get(name) - 1);
    const last = this.size - 1;
    const isLong = isBlock && !AS_WRITTEN.has(name) && this.#wide[last + 1] - this.#wide[first] > WIDE;
    const isTall = to > top && (element.isTall || isLong);
    if (isTall) {
      const add = (n, by) => this.deeper.set(n, (this.deeper.get(n) ?? 0) + by);
      add(top, 1);
      add(to, -1);
      [this.before[top], this.after[to - 1]] = [1, 1];
    }
    if (!isTall && !isBlock) return;
    [this.before[first], this.after[last]] = [1, 1];
    const around = this.#open.at(-1);
    if (around) around.isTall = true;
  }

  // A script or style, laid out as what it is. Gives where its closing tag begins.
  #code(tag, from, name) {
    const text = this.#text;
    const rest = new RegExp(`</${name}`, 'gi');
    rest.lastIndex = from;
    const to = rest.exec(text)?.index ?? text.length;
    const inside = text.slice(from, to);
    const isScript = name === 'script';
    const type = isScript ? /\btype\s*=\s*["']?([^"'\s>]*)/i.exec(text.slice(this.starts[tag], from))?.[1] : '';
    const json = isScript && /json|importmap|speculation/i.test(type) && jsonLayout(inside);
    const isCode = !isScript || !type || /^(module|(text|application)\/(x-)?(java|ecma)script)$/i.test(type);
    if (!json && !isCode) {
      this.#words(from, to);
      return to;
    }
    const layout = json || (isScript ? layoutOf(inside) : cssLayout(inside));
    const { tokens, pretty } = layout;
    if (!tokens.size) return to;
    const base = this.size;
    const part = json ? PART.json : isScript ? PART.script : PART.style;
    for (let n = 0; n < tokens.size; n++) {
      this.#gap = tokens.spaces[n];
      this.#add(from + tokens.starts[n], from + tokens.ends[n], tokens.kinds[n], part);
      if (tokens.mates[n] >= 0) this.mates[base + n] = base + tokens.mates[n];
      if (tokens.flags) this.flags[base + n] = tokens.flags[n];
    }
    for (const f of tokens.functions)
      this.functions.push({ ...f, at: from + f.at, open: base + f.open, close: base + f.close });
    this.inner.set(base, { from, pretty, size: tokens.size });
    this.#open.at(-1).isTall = true;
    return to;
  }
}

function laidOut(text, page) {
  const { size, starts, ends, kinds, spaces, parts, before, after, deeper, inner, mates } = page;
  const lines = { at: [], token: [], indent: [], fold: [] };
  const begin = (from, token, indent, fold = 0) => {
    lines.at.push(from);
    lines.token.push(token);
    lines.indent.push(indent === CONTINUED ? indent : Math.min(indent, DEEPEST));
    lines.fold.push(fold);
  };
  const lineOf = new Uint32Array(size);
  let [depth, column, isFresh] = [0, 0, true];
  for (let n = 0; n < size; n++) {
    depth += deeper.get(n) ?? 0;
    const code = inner.get(n);
    if (code) {
      const { from, pretty } = code;
      const base = lines.at.length;
      for (let k = 0; k < pretty.size; k++) {
        const indent = pretty.indent[k] === CONTINUED ? CONTINUED : depth + pretty.indent[k];
        begin(from + pretty.at[k], n + pretty.token[k], indent, pretty.fold[k] && base + pretty.fold[k]);
      }
      n += code.size - 1;
      isFresh = true;
      continue;
    }
    const long = ends[n] - starts[n];
    if (isFresh || before[n] || (spaces[n] && column + long > WIDE)) {
      // The attributes of a tag that is too long stand further in than what it holds.
      begin(starts[n], n, depth + (parts[n] === PART.tag && kinds[n] !== KIND.sign && !isFresh && !before[n] ? 2 : 0));
      column = 0;
    }
    lineOf[n] = lines.at.length - 1;
    column += long + spaces[n];
    isFresh = !!after[n];
    const rows = lineStarts(text.slice(starts[n], ends[n]));
    rows.forEach((from, k) => {
      const to = rows[k + 1] ?? long;
      for (let cut = k ? from : LONG; cut < to; cut += LONG) begin(starts[n] + cut, n, CONTINUED);
    });
  }
  for (let n = size - 1; n >= 0; n--)
    if (parts[n] === PART.tag && mates[n] > n && lineOf[mates[n]] > lineOf[n]) lines.fold[lineOf[n]] = lineOf[mates[n]];
  return {
    size: lines.at.length,
    at: Uint32Array.from(lines.at),
    token: Uint32Array.from(lines.token),
    indent: Uint16Array.from(lines.indent),
    fold: Uint32Array.from(lines.fold),
  };
}

/** The layout of src/code-layout.js for a page, with `parts` beside the kinds of its tokens. */
export function htmlLayout(text) {
  const page = new Page(text);
  const { size, mates, functions } = page;
  const columns = { starts: page.starts, ends: page.ends, kinds: page.kinds, parts: page.parts, flags: page.flags };
  const tokens = { size, ...columns, spaces: page.spaces, mates, rings: ringsOf(mates), functions };
  return { tokens, pretty: laidOut(text, page), raw: linesAsTheyAre(text, tokens), packed: true };
}
