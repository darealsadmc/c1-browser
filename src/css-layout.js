// A stylesheet laid out for reading: a line for each declaration and rule, in the shape of src/code-layout.js.
import { linesAsTheyAre, ringsOf } from './code-layout.js';
import { KIND } from './tokens.js';

// A comment, a text, an address without quotes, a sign that parts, spaces, or a word. What is open at the end of the
// text goes to its end.
const TOKEN = new RegExp(
  [
    /(\/\*[^]*?(?:\*\/|$))/,
    /("(?:[^"\\]|\\[^])*(?:"|$)|'(?:[^'\\]|\\[^])*(?:'|$))/,
    /(url\(\s*(?!["'\s])[^)]*\)?)/,
    /([{}:;,()[\]>+~])/,
    /(\s+)/,
    /((?:[^\s{}:;,()[\]>+~"'/\\]|\\[^]?|\/(?!\*))+)/,
  ]
    .map((part) => part.source)
    .join('|'),
  'gi',
);
const LONG = 400; // Letters of one line. An address can hold a whole picture

const isNumber = (word) => /^[-.\d]*\d[\w.%]*$|^#[\da-f]{3,8}$/i.test(word);

export function cssTokens(text) {
  const [starts, ends, kinds, spaces, mates] = [[], [], [], [], []];
  const open = [];
  let isApart = false;
  for (const m of text.matchAll(TOKEN)) {
    if (m[5]) {
      isApart = true;
      continue;
    }
    const n = starts.length;
    const [whole, comment, quoted, address, sign, , word] = m;
    const name = word?.startsWith('@') ? KIND.keyword : isNumber(word ?? '') ? KIND.number : KIND.name;
    starts.push(m.index);
    ends.push(m.index + whole.length);
    kinds.push(comment ? KIND.comment : quoted || address ? KIND.string : sign ? KIND.sign : name);
    spaces.push(Number(isApart));
    mates.push(-1);
    isApart = false;
    if (sign === '{') open.push(n);
    if (sign === '}' && open.length) {
      const from = open.pop();
      [mates[from], mates[n]] = [n, from];
    }
  }
  const rings = ringsOf(mates);
  return { size: starts.length, starts, ends, kinds, spaces: Uint8Array.from(spaces), mates, rings, functions: [] };
}

/** The layout of src/code-layout.js for a stylesheet. */
export function cssLayout(text) {
  const tokens = cssTokens(text);
  const { size, starts, ends, kinds, spaces, mates } = tokens;
  const lines = { at: [], token: [], indent: [], number: [] };
  const lineOf = new Uint32Array(size);
  const signOf = (n) => (kinds[n] === KIND.sign ? text[starts[n]] : '');
  let [depth, number] = [0, 0];
  const begin = (at, token, indent, isRest) => {
    lines.at.push(at);
    lines.token.push(token);
    lines.indent.push(indent);
    lines.number.push(isRest ? 0 : ++number);
  };
  let isFresh = true;
  for (let n = 0; n < size; n++) {
    const sign = signOf(n);
    if (sign === '}') depth = Math.max(0, depth - 1);
    const isComment = kinds[n] === KIND.comment;
    if ((isFresh && !(sign === ';' && n)) || (sign === '}' && signOf(n - 1) !== '{') || isComment)
      begin(starts[n], n, depth);
    lineOf[n] = lines.at.length - 1;
    if (sign === '{') spaces[n] = 1;
    if (signOf(n - 1) === ':' && depth > 0 && !isSelector(n)) spaces[n] = 1;
    for (let at = starts[n] + LONG; at < ends[n]; at += LONG) begin(at, n, depth + 1, true);
    if (sign === '{') depth++;
    isFresh = isComment || sign === '{' || sign === '}' || sign === ';';
    if (sign === '{' && signOf(n + 1) === '}') isFresh = false;
  }
  // `a:hover {` is no declaration. The next sign that ends one tells.
  function isSelector(from) {
    for (let n = from; n < size; n++) if ('{};'.includes(signOf(n) || ' ')) return signOf(n) === '{';
    return false;
  }
  const fold = new Uint32Array(lines.at.length);
  for (let n = size - 1; n >= 0; n--)
    if (mates[n] > n && lineOf[mates[n]] > lineOf[n]) fold[lineOf[n]] = lineOf[mates[n]];
  const pretty = {
    size: lines.at.length,
    at: Uint32Array.from(lines.at),
    token: Uint32Array.from(lines.token),
    indent: Uint16Array.from(lines.indent),
    number: Uint32Array.from(lines.number),
    fold,
  };
  return { tokens, pretty, raw: linesAsTheyAre(text, tokens), packed: true };
}
