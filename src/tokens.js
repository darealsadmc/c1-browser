// Cuts JavaScript into tokens without building a tree, so that a packed script of a megabyte takes a moment, and code
// that does not parse is still cut as far as it goes. Beside the tokens it says which bracket belongs to which, what a
// brace holds, where statements begin, and where functions are.

export const KIND = { name: 0, keyword: 1, number: 2, string: 3, template: 4, regexp: 5, sign: 6, comment: 7 };
// What is between two braces. A `body` belongs to a function that is part of an expression; nothing ends with it.
export const BRACE = { none: 0, block: 1, body: 2, object: 3, class: 4, switch: 5, template: 6 };
// Bits of `flags`
export const STATEMENT = 1; // It begins a statement, a member of a class, or what follows a case
export const FRESH = 2; // It cannot go on the line of the token before: a comment to the end of its line, or `await`
export const BINARY = 4; // An operator with something on both sides
export const TERNARY = 8; // ? and : of a choice
export const CALL = 16; // A bracket right behind a value: a call or an index
export const JOINED = 32; // The rest of a template after }

const wordsOf = (text) => new Set(text.split(' '));
const KEYWORDS = wordsOf(
  'break case catch class const continue debugger default delete do else export extends finally for function if import ' +
    'in instanceof new return super switch this throw try typeof var void while with null true false yield await let enum',
);
const LONGEST = 10; // Letters of a keyword
const VALUES = wordsOf('this super null true false');
const CONTROL = wordsOf('if for while switch with catch'); // What is in their brackets is not a value
const BEFORE_BLOCK = wordsOf('else do try finally catch');
const STOPS = wordsOf('break continue return debugger yield'); // A line that ends after them ends the statement
const GOES_ON = /[,;)\]}:]/; // What can follow the body of an arrow function on the next line
const BEFORE_FUNCTION = wordsOf('export default async');
const SIGNS =
  '>>>= ... === !== **= <<= >>= >>> &&= ||= ??= => == != <= >= && || ?? ?. ++ -- += -= *= /= %= &= |= ^= << >> **';
const BY_FIRST = Map.groupBy(SIGNS.split(' '), (s) => s.charCodeAt(0));
const PREFIXES = wordsOf('++ -- ! ~'); // Signs that can begin a statement
const OPENS = { ')': '(', ']': '[', '}': '{' };

// --- What a character can be part of
const [WORD, DIGIT, BLANK, LINE_END] = [1, 2, 4, 8];
const ASCII = Uint8Array.from({ length: 128 }, (_, c) => {
  const s = String.fromCharCode(c);
  if (/\d/.test(s)) return WORD | DIGIT;
  if (/[\w$\\]/.test(s)) return WORD;
  if (/[\r\n]/.test(s)) return LINE_END;
  return /\s/.test(s) ? BLANK : 0;
});
function classOf(c) {
  if (c < 128) return ASCII[c];
  if (Number.isNaN(c)) return 0;
  if (c === 0x2028 || c === 0x2029) return LINE_END;
  return /\s/.test(String.fromCharCode(c)) ? BLANK : WORD;
}
const [BACKSLASH, SLASH, STAR, DOT, TICK, DOLLAR, BRACE_OPEN, HASH] = [...'\\/*.`${#'].map((s) => s.charCodeAt(0));

// --- Where a token ends. Each gets the text and where the token begins.
function endOfLine(text, at) {
  while (at < text.length && classOf(text.charCodeAt(at)) !== LINE_END) at++;
  return at;
}
function endOfComment(text, at) {
  const end = text.indexOf('*/', at + 2);
  return end < 0 ? text.length : end + 2;
}
function endOfString(text, at) {
  const quote = text.charCodeAt(at);
  for (at++; at < text.length; at++) {
    const c = text.charCodeAt(at);
    if (c === BACKSLASH) at++;
    else if (c === quote) return at + 1;
    else if (c === 10 || c === 13) return at; // Never closed
  }
  return text.length;
}
// Up to the end of the template or to the next ${ in it.
function endOfTemplate(text, at) {
  for (; at < text.length; at++) {
    const c = text.charCodeAt(at);
    if (c === BACKSLASH) at++;
    else if (c === TICK) return at + 1;
    else if (c === DOLLAR && text.charCodeAt(at + 1) === BRACE_OPEN) return at;
  }
  return text.length;
}
// `at` can be inside the word already.
function endOfWord(text, at) {
  for (; at < text.length; at++) {
    const c = text.charCodeAt(at);
    if (c === BACKSLASH && text.charCodeAt(at + 2) === BRACE_OPEN)
      at = Math.max(at, text.indexOf('}', at)); // \u{61}
    else if (!(classOf(c) & WORD)) return at;
  }
  return text.length;
}
function endOfRegexp(text, at) {
  let inside = false; // Of [ ], where a slash ends nothing
  for (at++; at < text.length; at++) {
    const s = text[at];
    if (classOf(text.charCodeAt(at)) === LINE_END) return at;
    if (s === '\\') at++;
    else if (s === '/' && !inside) return endOfWord(text, at + 1);
    else if (s === '[' || s === ']') inside = s === '[';
  }
  return text.length;
}
const NUMBER = /0[xob][\da-f_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:e[+-]?[\d_]+)?n?/iy;
function endOfNumber(text, at) {
  NUMBER.lastIndex = at;
  return NUMBER.test(text) ? NUMBER.lastIndex : at + 1;
}
function endOfSign(text, at) {
  const found = BY_FIRST.get(text.charCodeAt(at))?.find((s) => text.startsWith(s, at));
  // a?.5:b is a choice and a number.
  if (found === '?.' && classOf(text.charCodeAt(at + 2)) & DIGIT) return at + 1;
  return at + (found?.length ?? 1);
}

// Numbers in a list that grows.
class Column {
  constructor(Type, size) {
    this.list = new Type(size);
  }
  set(at, value) {
    if (at >= this.list.length) {
      const old = this.list;
      this.list = new old.constructor(old.length * 2);
      this.list.set(old);
    }
    this.list[at] = value;
  }
}
const COLUMNS = {
  starts: Uint32Array,
  ends: Uint32Array,
  kinds: Uint8Array,
  flags: Uint8Array,
  mates: Int32Array, // Of a bracket the number of the other one, otherwise -1
  braces: Uint8Array,
};
const holdsStatements = (frame) =>
  frame.sign === '' || (frame.sign === '{' && frame.brace !== BRACE.object && frame.brace !== BRACE.template);

class Cutter {
  #text;
  #columns;
  #size = 0;
  #open = []; // Brackets that wait for their other half: { n, sign, ends, control, frame: the one around }
  #frame = { sign: '', brace: BRACE.block };
  #value = false; // A value has just ended, so a slash divides and a bracket calls
  #start = true; // A statement begins here
  #newline = true; // A line ended since the last token
  #arrow = -1; // The last } of an arrow function
  #fresh = false;
  #await = false; // `await` was the last token, or `++` or `--` right behind it
  #last = -1; // The token before, not counting comments, and what it says when it is a sign or a keyword
  #said = '';
  #functions = [];
  #broken; // The first bracket that does not fit

  constructor(text) {
    this.#text = text;
    const size = Math.max(16, text.length >> 2);
    this.#columns = Object.fromEntries(Object.entries(COLUMNS).map(([name, Type]) => [name, new Column(Type, size)]));
  }

  run() {
    const text = this.#text;
    let at = text.startsWith('#!') ? this.#comment(0, endOfLine(text, 0), true) : 0;
    while (at < text.length) {
      const c = classOf(text.charCodeAt(at));
      if (c & (BLANK | LINE_END)) {
        if (c === LINE_END) this.#newline = true;
        at++;
      } else at = this.#token(at, c);
    }
    for (const { frame } of this.#open) this.#endArrows(frame);
    this.#endArrows(this.#frame);
    const broken = this.#broken ?? this.#columns.starts.list[this.#open[0]?.n];
    return {
      size: this.#size,
      ...Object.fromEntries(Object.entries(this.#columns).map(([name, c]) => [name, c.list.slice(0, this.#size)])),
      functions: this.#functions,
      ...(broken !== undefined && { broken }),
    };
  }

  #token(at, kind) {
    const text = this.#text;
    const [c, next] = [text.charCodeAt(at), text.charCodeAt(at + 1)];
    if (c === SLASH && next === SLASH) return this.#comment(at, endOfLine(text, at), true);
    // Comments from the days when browsers did not know <script>.
    if (text.startsWith('<!--', at)) return this.#comment(at, endOfLine(text, at), true);
    if (this.#newline && text.startsWith('-->', at)) {
      this.#fresh = true; // It is only one where a line begins
      return this.#comment(at, endOfLine(text, at), true);
    }
    if (c === SLASH && next === STAR) return this.#comment(at, endOfComment(text, at), false);
    if (this.#isOver(text[at])) this.#endStatement();
    const isNumber = kind & DIGIT || (c === DOT && classOf(next) & DIGIT);
    if (isNumber) return this.#operand(KIND.number, at, endOfNumber(text, at));
    if (kind & WORD || c === HASH) return this.#word(at, endOfWord(text, at + 1));
    if (text[at] === '"' || text[at] === "'") return this.#operand(KIND.string, at, endOfString(text, at));
    if (c === TICK) return this.#template(at, at + 1, this.#value ? JOINED : 0);
    if (c === SLASH && !this.#value) return this.#operand(KIND.regexp, at, endOfRegexp(text, at));
    return this.#sign(at, endOfSign(text, at));
  }

  #push(kind, at, end, flags = 0) {
    const n = this.#size++;
    const { starts, ends, kinds, flags: bits, mates, braces } = this.#columns;
    starts.set(n, at);
    ends.set(n, end);
    kinds.set(n, kind);
    bits.set(n, flags | (this.#fresh ? FRESH : 0));
    mates.set(n, -1);
    braces.set(n, BRACE.none);
    this.#fresh = false;
    return n;
  }
  #comment(at, end, wholeLine) {
    this.#push(KIND.comment, at, end, this.#start ? STATEMENT : 0);
    this.#fresh = wholeLine;
    if (!wholeLine && /[\n\r\u2028\u2029]/.test(this.#text.slice(at, end))) this.#newline = true;
    return end;
  }
  // Everything that is not a comment. `value`: whether a value ends with it.
  #add(kind, at, end, { flags = 0, value = false, said = '' } = {}) {
    const isBody = this.#said === '=>' && said !== '{';
    const arrow = this.#last;
    // `await` is a name in a classic script, where the line end behind it ends a statement. In a module it changes
    // nothing. Which of the two a script is cannot be seen here, so the line end stays.
    if (this.#newline && this.#await) this.#fresh = true;
    this.#await = said === 'await' || (this.#said === 'await' && (said === '++' || said === '--'));
    const n = this.#push(kind, at, end, flags | (this.#start === true ? STATEMENT : 0));
    if (isBody) this.#shortArrow(arrow, n);
    this.#last = n;
    this.#said = said;
    this.#value = value;
    this.#start = false;
    this.#newline = false;
    return n;
  }
  #is(n, words) {
    const { starts, ends } = this.#columns;
    const at = starts.list[n];
    return n >= 0 && ends.list[n] - at === words.length && this.#text.startsWith(words, at);
  }
  // The token before this one that is no comment.
  #before(n) {
    do n--;
    while (n >= 0 && this.#kind(n) === KIND.comment);
    return n;
  }
  #kind(n) {
    return this.#columns.kinds.list[n];
  }

  // An arrow function without braces: its body begins at token n and goes on until its statement, its place in a list
  // or its bracket ends.
  #shortArrow(arrow, n) {
    const made = this.#functionAt(arrow, n);
    if (!made) return;
    made.isShort = true;
    const { choices = 0 } = this.#frame;
    (this.#frame.arrows ??= []).push({ made, choices });
  }
  // The last token ended the bodies that wait in this frame. At the colon of a choice only those that began in it.
  #endArrows(frame, choices = 0) {
    const { arrows = [] } = frame;
    while (arrows.length && arrows.at(-1).choices >= choices) arrows.pop().made.close = this.#last;
  }

  #endStatement() {
    this.#endArrows(this.#frame);
    this.#start = true;
    this.#value = false;
    Object.assign(this.#frame, { choices: 0, body: undefined, label: false, init: false });
  }
  // Whether the statement ended with the line, whatever comes next: nothing divides, calls or adds to an arrow.
  #isOver(sign) {
    if (!this.#newline || this.#start || !holdsStatements(this.#frame) || GOES_ON.test(sign)) return false;
    if (sign === '*' && this.#frame.brace === BRACE.class && !this.#frame.init) return true; // A member of its own
    return STOPS.has(this.#said) || this.#arrow === this.#last;
  }
  // A line that ends also ends the statement, when the next token cannot go on with it.
  #lineEnded() {
    if (this.#newline && this.#value && !this.#start && holdsStatements(this.#frame)) this.#endStatement();
  }

  #operand(kind, at, end) {
    this.#lineEnded();
    this.#add(kind, at, end, { value: true });
    return end;
  }
  // One piece of a template, and the bracket of ${ when one follows.
  #template(at, from, flags) {
    const end = endOfTemplate(this.#text, from);
    if (!flags) this.#lineEnded();
    this.#add(KIND.template, at, end, { flags, value: true });
    if (!this.#text.startsWith('${', end)) return end;
    this.#enter('${', BRACE.template, this.#add(KIND.sign, end, end + 2, { said: '${' }));
    return end + 2;
  }

  // A keyword is only a name after a dot and where a class or an object names its members.
  #isMember() {
    const { sign, brace, init } = this.#frame;
    if (this.#said === '.' || this.#said === '?.') return true;
    if (sign !== '{' || (brace !== BRACE.class && brace !== BRACE.object)) return false;
    return brace === BRACE.class ? !init : this.#said === '{' || this.#said === ',';
  }
  #word(at, end) {
    const words = end - at > LONGEST ? '' : this.#text.slice(at, end);
    if (words === 'of' && this.#value && this.#frame.isLoop) {
      this.#add(KIND.keyword, at, end, { said: words });
      return end;
    }
    if (words === 'yield' && !this.#frame.yields) return this.#operand(KIND.name, at, end);
    if (!KEYWORDS.has(words) || this.#isMember()) return this.#operand(KIND.name, at, end);
    if (words !== 'in' && words !== 'instanceof') this.#lineEnded();
    const begins = this.#start === true;
    const frame = this.#frame;
    const n = this.#add(KIND.keyword, at, end, { value: VALUES.has(words), said: words });
    if (words === 'function') frame.body = this.#isDeclared(n) ? BRACE.block : BRACE.body;
    else if (words === 'switch') frame.body = BRACE.switch;
    else if (words === 'class') Object.assign(frame, { body: BRACE.class, whole: this.#isDeclared(n) });
    else if (words === 'case' || words === 'default') frame.label = begins;
    return end;
  }
  // Whether the function or class at this token is a statement of its own.
  #isDeclared(n) {
    const { flags } = this.#columns;
    while (!(flags.list[n] & STATEMENT)) {
      n = this.#before(n);
      if (n < 0 || ![...BEFORE_FUNCTION].some((w) => this.#is(n, w))) return false;
    }
    return true;
  }

  #sign(at, end) {
    const words = this.#text.slice(at, end);
    if (words === '(' || words === '[' || words === '{') return this.#opens(words, at, end);
    if (Object.hasOwn(OPENS, words)) return this.#closes(words, at, end);
    if (PREFIXES.has(words)) this.#lineEnded();
    if (words === ':') return this.#colon(at, end);
    if (words === ',' || words === ';') this.#endArrows(this.#frame);
    const step = words === '++' || words === '--';
    const two = this.#value && !step && !PREFIXES.has(words) && !/^(\.|\?\.|\.\.\.|,|;)$/.test(words);
    const flags = (two ? BINARY : 0) | (words === '?' ? TERNARY : 0);
    this.#add(KIND.sign, at, end, { flags, value: step && this.#value, said: words });
    if (words === '?') this.#frame.choices = (this.#frame.choices ?? 0) + 1;
    else if (words === '=') this.#frame.init = true;
    else if (words === ';' && holdsStatements(this.#frame)) this.#endStatement();
    return end;
  }
  #colon(at, end) {
    const frame = this.#frame;
    const choice = frame.choices > 0;
    if (choice) this.#endArrows(frame, frame.choices);
    this.#add(KIND.sign, at, end, { flags: choice ? TERNARY | BINARY : 0, said: ':' });
    if (choice) frame.choices--;
    else if (holdsStatements(frame)) {
      // What follows a case begins a line. What follows a label is a statement too, but stays beside it.
      this.#start = frame.label ? true : 'beside';
      frame.label = false;
    }
    return end;
  }

  #enter(sign, brace, n, more = {}) {
    this.#columns.braces.set(n, brace);
    this.#open.push({ n, sign, frame: this.#frame, ...more });
    this.#frame = { sign, brace, yields: more.yields ?? this.#frame.yields };
  }
  #opens(words, at, end) {
    const frame = this.#frame;
    if (words === '{' && !frame.body && this.#said !== ')') this.#lineEnded();
    if (words !== '{') {
      const isLoop = this.#said === 'for' || (this.#said === 'await' && this.#is(this.#before(this.#last), 'for'));
      const control = words === '(' && (isLoop || CONTROL.has(this.#said));
      const flags = this.#value ? CALL : 0;
      this.#enter(words, BRACE.none, this.#add(KIND.sign, at, end, { flags, said: words }), { control });
      this.#frame.isLoop = isLoop;
      return end;
    }
    const brace = this.#braceOf(frame);
    const before = this.#last;
    const yields = this.#yieldsIn(frame, before);
    const n = this.#add(KIND.sign, at, end, { said: words });
    const made = brace === BRACE.block || brace === BRACE.body ? this.#functionAt(before, n) : undefined;
    // A class is a statement or a value. The body of a method ends the member.
    const ends = brace === BRACE.class ? frame.whole : brace === BRACE.block || brace === BRACE.switch;
    frame.body = undefined;
    this.#enter(words, brace, n, { ends, made, yields });
    this.#start = brace !== BRACE.object;
    return end;
  }
  #braceOf(frame) {
    if (frame.body) return frame.body;
    if (this.#said === '=>') return BRACE.body;
    if (frame.sign === '{' && frame.brace === BRACE.class && !frame.init) return BRACE.block;
    if (this.#said === ')') return frame.brace === BRACE.object ? BRACE.body : BRACE.block;
    return this.#start || BEFORE_BLOCK.has(this.#said) ? BRACE.block : BRACE.object;
  }
  // Whether `yield` is a word of the language between the braces that open now, behind the token `before`.
  #yieldsIn(frame, before) {
    if (this.#is(before, '=>')) return false;
    if (!this.#is(before, ')') || this.#columns.mates.list[before] < 0) return frame.yields;
    const isMember = frame.brace === BRACE.class || frame.brace === BRACE.object;
    let n = this.#before(this.#columns.mates.list[before]);
    if (this.#is(n, '*')) return true;
    if (this.#is(n, 'function') && !isMember) return false;
    if (!isMember && this.#kind(n) !== KIND.name) return frame.yields; // if (…) {
    n = this.#before(this.#is(n, ']') && isMember ? this.#columns.mates.list[n] : n);
    if (this.#is(n, '*')) return isMember || this.#is(this.#before(n), 'function');
    return isMember || this.#is(n, 'function') ? false : frame.yields;
  }
  // The function whose body opens at `open`, when it is one: { at: its first character, name, open, close }. `isShort`:
  // a body without braces, from its first to its last token.
  #functionAt(before, open) {
    const { starts, mates } = this.#columns;
    const arrow = this.#is(before, '=>');
    if (!arrow && !this.#is(before, ')')) return undefined;
    const closing = arrow ? this.#before(before) : before;
    let first = mates.list[closing] >= 0 ? mates.list[closing] : closing; // Of one parameter without brackets itself
    let name = '';
    if (!arrow) {
      first = this.#before(first);
      const isStar = this.#is(first, '*');
      if (!isStar && !this.#is(first, 'function')) {
        if (this.#kind(first) === KIND.sign || this.#kind(first) === KIND.keyword) return undefined; // if (…) {
        name = this.#words(first);
      }
      if (this.#is(this.#before(first), '*')) first = this.#before(first);
      if (this.#is(this.#before(first), 'function')) first = this.#before(first);
    }
    if (this.#is(this.#before(first), 'async')) first = this.#before(first);
    // One without a name is called after what it is given to, as V8 does.
    const sign = this.#before(first);
    const target = this.#before(sign);
    const given = this.#is(sign, '=') || this.#is(sign, ':');
    if (!name && given && this.#kind(target) === KIND.name) name = this.#words(target);
    const made = { at: starts.list[first], name, open, close: open, ...(arrow && { isArrow: true }) };
    this.#functions.push(made);
    return made;
  }
  #words(n) {
    const { starts, ends } = this.#columns;
    return this.#text.slice(starts.list[n], Math.min(ends.list[n], starts.list[n] + 80));
  }

  // Whatever was opened later and never closed is given up.
  #closes(words, at, end) {
    const fits = (sign) => sign === OPENS[words] || (words === '}' && sign === '${');
    if (!fits(this.#frame.sign)) {
      this.#broken ??= at;
      const known = this.#open.findLastIndex((o) => fits(o.sign));
      if (known < 0) {
        this.#add(KIND.sign, at, end, { value: true, said: words });
        return end;
      }
      for (const o of [...this.#open.slice(known + 2)].reverse()) this.#endArrows(o.frame);
      this.#endArrows(this.#frame);
      this.#frame = this.#open[known + 1].frame;
      this.#open.length = known + 1;
    }
    this.#endArrows(this.#frame);
    const { sign, brace } = this.#frame;
    this.#start = false;
    const { n: open, frame, control, ends, made } = this.#open.pop();
    const n = this.#add(KIND.sign, at, end, { value: !control && !ends, said: words });
    this.#columns.mates.set(open, n);
    this.#columns.mates.set(n, open);
    this.#columns.braces.set(n, brace);
    this.#frame = frame;
    if (made) made.close = n;
    if (made?.isArrow) this.#arrow = n;
    if (sign === '${') return this.#template(end, end, JOINED);
    if (ends && holdsStatements(frame)) this.#endStatement();
    return end;
  }
}

export const tokenize = (text) => new Cutter(text).run();
