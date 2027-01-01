// JSON to read: laid out one member a line, without changing a character of it, and with the way to every value. A text
// that was cut in the middle is laid out as far as it goes.
import { INDENT, linesAsTheyAre, ringsOf } from './code-layout.js';
import { step } from './field-way.js';
import { addressesOf } from './repeated.js';
import { KIND } from './tokens.js';

const WIDE = 100; // Letters of a line, when nobody says how many fit
const FLAT = 80; // A list of single values up to this long stays in one line
const MANY = 16; // One with more values than this fills its lines
const LEAST = 24; // Letters a line has, however deep it stands
const CLOSES = { '}': '{', ']': '[' };
const WORD = /-?\d[\d.eE+-]*|true\b|false\b|null\b/y;
const BLANK = /\s*/y;

const matched = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? '';
};
// Where a text that begins at `at` ends: behind its last quote, or where everything ends.
export function endOfString(text, at) {
  for (let quote = text.indexOf('"', at + 1); quote >= 0; quote = text.indexOf('"', quote + 1)) {
    let before = quote;
    while (text[before - 1] === '\\') before--;
    if ((quote - before) % 2 === 0) return quote + 1;
  }
  return text.length;
}

// The tokens in the shape src/tokens.js gives them, with `signs`. Undefined when this is not JSON.
export function jsonTokens(text) {
  const [starts, ends, kinds, signs, mates] = [[], [], [], [], []];
  const open = [];
  const add = (from, to, kind, sign = '') => {
    starts.push(from);
    ends.push(to);
    kinds.push(kind);
    signs.push(sign);
    return mates.push(-1) - 1;
  };
  let isCut = false;
  for (let at = matched(BLANK, text, 0).length; at < text.length; at += matched(BLANK, text, at).length) {
    const c = text[at];
    if (c === '"') {
      const end = endOfString(text, at);
      add(at, end, KIND.string);
      at = end;
    } else if ('{}[],:'.includes(c)) {
      const n = add(at, at + 1, KIND.sign, c);
      at++;
      if (c === '{' || c === '[') open.push(n);
      else if (c in CLOSES) {
        const from = open.pop();
        if (signs[from] !== CLOSES[c]) return undefined;
        [mates[from], mates[n]] = [n, from];
      } else if (c === ':') {
        if (kinds[n - 1] !== KIND.string || signs[open.at(-1)] !== '{') return undefined;
        kinds[n - 1] = KIND.name;
      }
    } else {
      const word = matched(WORD, text, at);
      // The first letters of a word at the very end are where the text was cut.
      isCut = !word && open.length > 0 && /^(-|[a-z]{1,4})$/.test(text.slice(at, at + 9));
      if (!word && !isCut) return undefined;
      const end = at + (word.length || text.length);
      add(at, Math.min(end, text.length), /^[-\d]/.test(word) ? KIND.number : KIND.keyword);
      at = Math.min(end, text.length);
    }
  }
  if (!starts.length) return undefined;
  const spaces = Uint8Array.from(signs, (_, n) => Number(signs[n - 1] === ':' || signs[n - 1] === ','));
  return {
    size: starts.length,
    starts,
    ends,
    kinds,
    signs,
    mates,
    spaces,
    functions: [],
    isCut: isCut || open.length > 0,
  };
}

function laidOut({ size, starts, ends, kinds, signs, mates }, wide) {
  const lines = { at: [], token: [], indent: [], number: [] };
  const lineOf = new Uint32Array(size);
  const around = []; // Whether each open bracket gives its contents lines of their own
  let [depth, room, number] = [0, 0, 0];
  const begin = (at, token, indent, isRest = false) => {
    lines.at.push(at);
    lines.token.push(token);
    lines.indent.push(indent);
    lines.number.push(isRest ? 0 : ++number);
    room = Math.max(LEAST, wide - indent * INDENT);
  };
  const isFlat = (n) => {
    const end = mates[n];
    if (end === n + 1) return true;
    if (end < 0 || signs[n] !== '[') return false;
    for (let k = n + 1; k < end; k++) if (signs[k] === '{' || signs[k] === '[') return false;
    return ends[end] - starts[n] <= Math.min(FLAT, room) || end - n > 2 * MANY;
  };
  // A new line before a token: of its own, as the rest of a long list, or none.
  const breakAt = (n, long) => {
    const [before, isIn] = [signs[n - 1], around.at(-1)];
    if (signs[n] in CLOSES) {
      if (around.pop()) begin(starts[n], n, --depth);
    } else if (isIn === undefined) {
      // Several texts behind each other, as in JSON Lines, begin a line each.
      begin(starts[n], n, depth);
    } else if (isIn && /^[,{[]$/.test(before)) begin(starts[n], n, depth);
    else if (!isIn && before === ',' && long + 2 > room) begin(starts[n], n, depth + 1, true);
  };
  // What is wider than the line goes on below, a little further in.
  const wrap = (n) => {
    let at = starts[n] + Math.max(room, 1);
    while (at < ends[n]) {
      begin(at, n, depth + 1, true);
      at += room;
    }
    room = at - ends[n];
  };
  for (let n = 0; n < size; n++) {
    const long = ends[n] - starts[n];
    breakAt(n, long);
    lineOf[n] = lines.at.length - 1;
    if (long > room && kinds[n] === KIND.string) wrap(n);
    else room -= long + 1;
    if (signs[n] !== '{' && signs[n] !== '[') continue;
    around.push(!isFlat(n));
    if (around.at(-1)) depth++;
  }
  const fold = new Uint32Array(lines.at.length);
  for (let n = size - 1; n >= 0; n--)
    if (mates[n] > n && lineOf[mates[n]] > lineOf[n]) fold[lineOf[n]] = lineOf[mates[n]];
  return {
    size: lines.at.length,
    at: Uint32Array.from(lines.at),
    token: Uint32Array.from(lines.token),
    indent: Uint16Array.from(lines.indent),
    number: Uint32Array.from(lines.number),
    fold,
  };
}

// The layout of src/code-layout.js for JSON, or undefined when the text is something else.
export function jsonLayout(text, wide = WIDE) {
  const tokens = jsonTokens(text);
  if (!tokens) return undefined;
  tokens.rings = ringsOf(tokens.mates);
  return { tokens, pretty: laidOut(tokens, wide), raw: linesAsTheyAre(text, tokens), packed: true };
}

// --- The way to a value: ['context', 'userAgent'] or ['list', 0]
const spelled = (step) => {
  if (typeof step === 'number') return `[${step}]`;
  return /^[A-Za-z_$][\w$]*$/.test(step) ? `.${step}` : `[${JSON.stringify(step)}]`;
};
export const sayPath = (path) => `$${path.map(spelled).join('')}`;
// `$.a.b[0]`, `a.b[0]` and `$["a b"]`; undefined while it is only half written.
export function readPath(text) {
  const rest = text
    .trim()
    .replace(/^\$?(?=[.[]|$)/, '')
    .replace(/^(?=[^.[])/, '.');
  const STEP = /\.([^.[\]]+)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/y;
  const path = [];
  while (STEP.lastIndex < rest.length) {
    const m = STEP.exec(rest);
    if (!m) return undefined;
    path.push(m[1] ?? (m[2] === undefined ? JSON.parse(m[3]) : Number(m[2])));
  }
  return path;
}

const keyAt = (text, { starts, ends }, n) => {
  const raw = text.slice(starts[n], ends[n]);
  try {
    return JSON.parse(raw);
  } catch {
    return raw.replaceAll('"', '');
  }
};
// The token a value begins with, for every member of the bracket `n`. Names that come twice are told apart.
function membersOf(text, tokens, n) {
  const { size, kinds, signs, mates } = tokens;
  const end = mates[n] < 0 ? size : mates[n];
  const out = [];
  for (let k = n + 1; k < end; k++) {
    if (signs[k] === ',') continue;
    const isKey = kinds[k] === KIND.name;
    const value = isKey ? k + 2 : k;
    if (value >= end) break;
    out.push({ step: isKey ? keyAt(text, tokens, k) : out.length, value, key: isKey ? k : undefined });
    k = mates[value] > value ? mates[value] : value;
  }
  if (signs[n] !== '{') return out;
  const steps = addressesOf(out.map((m) => m.step));
  return out.map((m, k) => ({ ...m, step: steps[k] }));
}
const placeOf = ({ starts, ends, mates }, { value, key }) => ({
  at: starts[value],
  end: ends[Math.max(value, mates[value])],
  ...(key !== undefined && { key: starts[key] }),
});

// Where the value of a path stands: { at, end, key }, `key` being where its name does.
export function findPath(text, tokens, path) {
  let found = { value: 0 };
  for (const step of path) {
    found = membersOf(text, tokens, found.value).find((m) => String(m.step) === String(step));
    if (!found) return undefined;
  }
  return placeOf(tokens, found);
}

// The same for a way as src/unwrap.js writes it, "data.d (base64).screen", in which a name with a point stands in
// quotes. What is inside something wrapped stands where its wrapping does.
export function findField(text, tokens, field) {
  const outside = field.replace(/(^| )\([a-z0-9 ]+\).*$/i, '');
  const look = (value, rest) => {
    if (!rest) return { value };
    for (const m of membersOf(text, tokens, value)) {
      const name = step(m.step);
      if (rest === name) return m;
      const deeper =
        /^(\.|\[")/.test(rest.slice(name.length)) &&
        rest.startsWith(name) &&
        look(m.value, rest.slice(name.length).replace(/^\./, ''));
      if (deeper) return deeper;
    }
    return undefined;
  };
  const found = look(0, field) ?? look(0, outside);
  return found && placeOf(tokens, found);
}

// The way to what stands at a character.
export function pathAt(text, tokens, at) {
  const { starts, ends, mates, size } = tokens;
  const path = [];
  let value = 0;
  while (mates[value] !== value && value < size) {
    const inside = membersOf(text, tokens, value).find((m) => {
      const { at: from, end, key } = placeOf(tokens, m);
      const isOpen = mates[m.value] < 0 && /[{[]/.test(tokens.signs[m.value]);
      return at >= (key ?? from) && (isOpen || at < end);
    });
    if (!inside) break;
    path.push(inside.step);
    value = inside.value;
    if (!/[{[]/.test(tokens.signs[value]) || at < starts[value] || at < ends[value]) break;
  }
  return path;
}
