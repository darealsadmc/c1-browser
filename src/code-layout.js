// Lays packed code out in lines that can be read, without changing a character of it: only spaces and line ends are
// added. Every line says where in the script it begins, so a place on the screen is always a place in the file.
import { lineStarts } from './places.js';
import { spacesOf } from './code-spaces.js';
import { BINARY, BRACE, CALL, FRESH, KIND, STATEMENT, TERNARY, tokenize } from './tokens.js';

export const INDENT = 2; // Spaces
const WIDE = 100; // What is longer is broken, where there is a place for it
const BODY = 3; // What the contents of a block count for, as they get lines of their own
const RAW_WIDE = 200; // The unchanged text is cut into lines of at most this length
const LONG = 300; // A line of the file that nobody wrote by hand
const TABLE = 8; // A list with more entries than this, all of them short, fills its lines

const isBlock = (brace) => brace !== BRACE.none && brace !== BRACE.object && brace !== BRACE.template;

// The signs an expression can be parted at, the loosest first. Lines end behind the first ones and before the others.
const SEPARATORS = [
  (s) => s === ',' || s === ';',
  (s, flags) => !!(flags & TERNARY),
  (s) => s === '||' || s === '&&' || s === '??',
  (s, flags) => s === '+' && !!(flags & BINARY),
];
const COMMA = 0;

class Layout {
  #text;
  #t;
  #breaks; // Of a token that begins a line its indent + 1, otherwise 0
  #inner; // Of an opening bracket how many characters are inside, without the contents of blocks
  #tall; // Of an opening bracket whether something inside has lines of its own anyway
  #waiting = [];

  constructor(text, tokens) {
    this.#text = text;
    this.#t = tokens;
    this.#breaks = new Uint16Array(tokens.size);
    this.#measure();
    this.#waiting.push({ from: 0, to: tokens.size, indent: 0, brace: BRACE.block });
    while (this.#waiting.length) this.#group(this.#waiting.pop());
    this.#afterComments();
  }
  get breaks() {
    return this.#breaks;
  }

  #measure() {
    const { size, mates, braces } = this.#t;
    this.#inner = new Uint32Array(size);
    this.#tall = new Uint8Array(size);
    const open = [];
    let [sum, tall] = [0, 0];
    for (let n = 0; n < size; n++) {
      if (mates[n] > n) {
        open.push([n, sum, tall]);
        [sum, tall] = [0, 0];
      } else if (mates[n] >= 0) {
        const [at, before, was] = open.pop();
        const block = isBlock(braces[n]) && n > at + 1;
        this.#inner[at] = sum;
        this.#tall[at] = tall;
        sum = before + (block ? BODY : sum + 2);
        tall ||= was || block;
      } else sum += this.#length(n);
    }
  }
  #length(n) {
    return this.#t.ends[n] - this.#t.starts[n] + 1;
  }
  // The token after this one, or after what it opens.
  #next(n) {
    return Math.max(n, this.#t.mates[n]) + 1;
  }
  #says(n, words) {
    const { size, starts, ends } = this.#t;
    return n >= 0 && n < size && ends[n] - starts[n] === words.length && this.#text.startsWith(words, starts[n]);
  }

  #group({ from, to, indent, brace }) {
    if (from >= to) return;
    if (isBlock(brace)) this.#statements(from, to, indent, brace);
    else this.#list(from, to, indent, brace);
  }

  #statements(from, to, indent, brace) {
    let deeper = 0; // What follows a case
    const put = (begin, end) => {
      const isCase = brace === BRACE.switch && (this.#says(begin, 'case') || this.#says(begin, 'default'));
      if (isCase) deeper = 0;
      this.#breaks[begin] = indent + deeper + 1;
      this.#expression(begin, end, indent + deeper);
      if (isCase) deeper = 1;
    };
    let begin = from;
    for (let n = from; n < to; n = this.#next(n)) {
      if (n === begin || !(this.#t.flags[n] & STATEMENT) || this.#clings(n)) continue;
      put(begin, n);
      begin = n;
    }
    put(begin, to);
  }
  // What begins a statement and still belongs on the line before: } else {, a lone semicolon, a comment beside code.
  #clings(n) {
    const { kinds, starts, ends, mates } = this.#t;
    if (kinds[n] === KIND.comment) return !/[\r\n]/.test(this.#text.slice(ends[n - 1], starts[n]));
    if (this.#says(n, ';')) return true;
    if (!this.#says(n - 1, '}')) return false;
    if (this.#says(n, 'while')) return this.#says(mates[n - 1] - 1, 'do');
    return ['else', 'catch', 'finally'].some((s) => this.#says(n, s));
  }

  // What is between two brackets that hold no statements.
  #list(from, to, indent, brace) {
    const [open, close] = [from - 1, to];
    const commas = brace === BRACE.template ? [] : this.#separators(from, to, COMMA);
    const isObject = brace === BRACE.object;
    const isCall = !!(this.#t.flags[open] & CALL);
    const tall = this.#tall[open] && (isObject || (commas.length > 0 && !isCall));
    if (!(tall || (commas.length && this.#inner[open] > WIDE))) {
      this.#expression(from, to, indent, { parted: commas.length > 0 || brace === BRACE.template });
      return;
    }
    this.#breaks[close] = indent + 1;
    const starts = [from, ...commas.map((n) => n + 1).filter((n) => n < to)];
    if (this.#isTable(starts, to)) {
      this.#table(starts, to, indent + 1);
      this.#inside(from, to, indent + 1);
      return;
    }
    starts.forEach((n, k) => {
      this.#breaks[n] = indent + 2;
      this.#expression(n, starts[k + 1] ?? to, indent + 1);
    });
  }
  // Numbers, texts or names, each with a sign or two.
  #isTable(starts, to) {
    return starts.length > TABLE && to - starts[0] <= 3 * starts.length && !this.#measured(starts[0], to).tall;
  }
  #table(starts, to, indent, begun = -Infinity) {
    const { starts: places, ends } = this.#t;
    let line = begun;
    starts.forEach((n, k) => {
      const last = (starts[k + 1] ?? to) - 1;
      if (ends[last] - line <= WIDE) return;
      this.#breaks[n] = indent + 1;
      line = places[n];
    });
  }

  // Not looking into brackets.
  #separators(from, to, kind) {
    const { flags, kinds, starts, ends } = this.#t;
    const out = [];
    for (let n = from; n < to; n = this.#next(n)) {
      if (kinds[n] !== KIND.sign || ends[n] - starts[n] > 2) continue;
      if (SEPARATORS[kind](this.#text.slice(starts[n], ends[n]), flags[n])) out.push(n);
    }
    return out;
  }
  #measured(from, to) {
    const { mates, braces } = this.#t;
    let [width, tall] = [0, false];
    for (let n = from; n < to; n = this.#next(n)) {
      if (mates[n] <= n) width += this.#length(n);
      else {
        const block = isBlock(braces[n]);
        width += block ? BODY : this.#inner[n] + 2;
        tall ||= !!this.#tall[n] || (block && mates[n] > n + 1);
      }
    }
    return { width, tall };
  }

  // A statement, or one entry of a list. `parted` says that its commas were dealt with.
  #expression(from, to, indent, { parted = false } = {}) {
    if (!parted) this.#part(from, to, indent, COMMA);
    this.#inside(from, to, indent);
  }
  // Parts it at its commas when it is too long, each piece that is still too long at its choices, and so on.
  #part(from, to, indent, kind) {
    if (kind === SEPARATORS.length) return;
    const behind = kind === COMMA;
    const signs = this.#separators(from, to, kind);
    const cuts = signs.map((n) => (behind ? n + 1 : n)).filter((n) => n < to && n > from);
    const { width, tall } = this.#measured(from, to);
    if (width <= WIDE && !(behind && tall && cuts.length)) return;
    if (behind && this.#isTable([from, ...cuts], to)) {
      this.#table(cuts, to, indent + 1, this.#t.starts[from]);
      return;
    }
    for (const n of cuts) this.#breaks[n] = indent + 2;
    [from, ...cuts].forEach((n, k) => this.#part(n, cuts[k] ?? to, k ? indent + 1 : indent, kind + 1));
  }
  // The brackets in it come later, each with the indent of the line it opens on.
  #inside(from, to, indent) {
    const { mates, braces } = this.#t;
    let now = indent;
    for (let n = from; n < to; n = this.#next(n)) {
      if (this.#breaks[n]) now = this.#breaks[n] - 1;
      if (mates[n] < n + 2) continue;
      const block = isBlock(braces[n]);
      if (block) this.#breaks[mates[n]] = now + 1;
      this.#waiting.push({ from: n + 1, to: mates[n], brace: braces[n], indent: now + Number(block) });
    }
  }

  // Nothing can follow a comment to the end of the line.
  #afterComments() {
    let now = 0;
    for (let n = 0; n < this.#breaks.length; n++) {
      if (this.#t.flags[n] & FRESH && !this.#breaks[n]) this.#breaks[n] = now + 1;
      if (this.#breaks[n]) now = this.#breaks[n] - 1;
    }
  }
}

// Lines as columns of numbers:
//   at      where in the script it begins
//   token   the token it begins with, or the one it is in the middle of
//   indent  how deep it stands; CONTINUED when it is the rest of a token of several lines and keeps its own spaces
//   fold    of a line that opens something the line where that ends, otherwise 0
// and `step`: how many letters further in the next deeper line stands.
export const CONTINUED = 65535;
class Lines {
  at = [];
  token = [];
  indent = [];
  add(at, token, indent) {
    this.at.push(at);
    this.token.push(token);
    this.indent.push(indent);
  }
  packed({ fold, step }) {
    const size = this.at.length;
    return {
      size,
      at: Uint32Array.from(this.at),
      token: Uint32Array.from(this.token),
      indent: Uint16Array.from(this.indent),
      fold,
      step,
    };
  }
}

function laidOut(text, tokens) {
  const { breaks } = new Layout(text, tokens);
  const { size, starts, ends, kinds, mates } = tokens;
  const lines = new Lines();
  const lineOf = new Uint32Array(size);
  for (let n = 0; n < size; n++) {
    if (breaks[n]) lines.add(starts[n], n, breaks[n] - 1);
    lineOf[n] = lines.at.length - 1;
    if (kinds[n] !== KIND.comment && kinds[n] !== KIND.template) continue;
    const inner = lineStarts(text.slice(starts[n], ends[n])).slice(1);
    for (const at of inner) lines.add(starts[n] + at, n, CONTINUED);
  }
  const fold = new Uint32Array(lines.at.length);
  // The outermost bracket that is still open at the end of its line.
  for (let n = size - 1; n >= 0; n--) if (mates[n] > n && breaks[mates[n]]) fold[lineOf[n]] = lineOf[mates[n]];
  return lines.packed({ fold, step: INDENT });
}

const TAB = 4; // Letters a tab is as wide as
/** How many letters further in most deeper lines of a file stand than the line before them. */
function stepOf(text, starts) {
  const seen = new Map();
  let before = 0;
  for (const from of starts) {
    let [at, deep] = [from, 0];
    for (; text[at] === ' ' || text[at] === '\t'; at++) deep += text[at] === ' ' ? 1 : TAB;
    if (at >= text.length || text[at] === '\n' || text[at] === '\r') continue;
    if (deep - before > 1) seen.set(deep - before, (seen.get(deep - before) ?? 0) + 1);
    before = deep;
  }
  return [...seen].reduce((best, one) => (one[1] > best[1] ? one : best), [INDENT, 0])[0];
}

// The text as it is. Lines that are too long to be drawn are cut.
function unchanged(text, starts, tokens, wide = RAW_WIDE) {
  const lines = new Lines();
  const lineOf = new Uint32Array(tokens.size);
  let [token, known] = [0, 0];
  starts.forEach((from, k) => {
    const to = starts[k + 1] ?? text.length;
    for (let at = from; at < to || at === from; at += wide) {
      while (token < tokens.size - 1 && tokens.ends[token] <= at) token++;
      for (; known < tokens.size && tokens.starts[known] < at; known++) lineOf[known] = lines.at.length - 1;
      lines.add(at, token, at === from ? 0 : CONTINUED);
    }
  });
  for (; known < tokens.size; known++) lineOf[known] = lines.at.length - 1;
  const fold = new Uint32Array(lines.at.length);
  // Only what hides a line: the one with the closing bracket stays.
  for (let n = tokens.size - 1; n >= 0; n--)
    if (tokens.mates[n] > n && lineOf[tokens.mates[n]] > lineOf[n] + 1) fold[lineOf[n]] = lineOf[tokens.mates[n]];
  return lines.packed({ fold, step: stepOf(text, starts) });
}

/** Which of three colours each bracket has, from the outside in, so that two that belong together are seen. */
export function ringsOf(mates) {
  const rings = new Uint8Array(mates.length);
  let depth = 0;
  for (let n = 0; n < mates.length; n++) {
    if (mates[n] > n) rings[n] = depth++ % 3;
    else if (mates[n] >= 0) rings[n] = --depth % 3;
  }
  return rings;
}

export const linesAsTheyAre = (text, tokens, wide) => unchanged(text, lineStarts(text), tokens, wide);

// Whether a program wrote the file: most of it is in lines nobody would write.
function isPacked(text, starts) {
  const long = starts.reduce((n, at, k) => {
    const size = (starts[k + 1] ?? text.length) - at;
    return n + (size > LONG ? size : 0);
  }, 0);
  return long > text.length / 2;
}

export function layoutOf(text) {
  const tokens = tokenize(text);
  const starts = lineStarts(text);
  return {
    tokens: { ...tokens, spaces: spacesOf(text, tokens), rings: ringsOf(tokens.mates) },
    pretty: laidOut(text, tokens),
    raw: unchanged(text, starts, tokens),
    packed: isPacked(text, starts),
  };
}

// The line a character is on. What is between two lines belongs to the one before.
export function lineAt({ at, size }, offset) {
  let [low, high] = [0, size - 1];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (at[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

// The pieces of one line, as { at, text, kind, n }: `n` is the token and `kind` its kind, or -1 for spaces between.
export function piecesOf(text, { tokens, pretty, raw }, line, { asIs = false } = {}) {
  const lines = asIs ? raw : pretty;
  const { starts, ends, kinds, spaces } = tokens;
  const from = lines.at[line];
  const limit = lines.at[line + 1] ?? text.length;
  const out = [];
  let last = from;
  for (let n = lines.token[line]; n < tokens.size && starts[n] < limit; n++) {
    const [a, b] = [Math.max(from, starts[n]), Math.min(limit, ends[n])];
    if (b <= from) continue;
    if (asIs) {
      if (a > last) out.push({ at: last, text: text.slice(last, a), kind: -1 });
    } else if (out.length && spaces[n]) out.push({ at: a, text: ' ', kind: -1, added: true });
    out.push({ at: a, text: text.slice(a, b), kind: kinds[n], n });
    last = b;
  }
  if (asIs && last < limit) out.push({ at: last, text: text.slice(last, limit), kind: -1 });
  const end = out.at(-1);
  if (end) end.text = end.text.replace(/[\r\n\u2028\u2029]+$/, '');
  return out;
}

export function textOfLine(text, layout, line, options) {
  const { indent } = options?.asIs ? layout.raw : layout.pretty;
  const inset = indent[line] === CONTINUED ? 0 : indent[line] * INDENT;
  return ' '.repeat(inset) + piecesOf(text, layout, line, options).map((p) => p.text).join(''); // prettier-ignore
}
export function textOf(text, layout) {
  return Array.from({ length: layout.pretty.size }, (_, n) => textOfLine(text, layout, n)).join('\n');
}
