// The filter field. Words must all fit; a minus excludes. A word can name a field:
//   host:cloudflare status:4xx error:ERR_FAILED down:>10k api:getParameter -type:font fn:apply script:54 /pattern/
// `mark:red` is a mark of this colour or with this text, `mark:*` any. `host:=a.com` is exactly that host, `func-is:`
// and the like also tell upper and lower case apart. func: is the name of a function and the address of its script. In
// "quotes", \" is a quote and \\ a backslash. `host:\=x` has the text `=x`, where `host:=x` is x.
// `sent:$.event.type=move` is a field inside of the requests, see src/request-fields.js; without `=` any value fits.
// `status:403,5xx` and `type:json,text` are one of these, `status:none` a request without a code. `error:*` is any
// network error, `error:-2` the one with this number.
// Whoever filters puts the values into `inside` of the requests before, because reading them takes time.
import { errorOf, host, opOf, reading, valueOf } from './format.js';
import { readField, sayField, shownValue } from './request-fields.js';
import { functionNames, patternFits, wordFits } from './word-search.js';

// With the address of its script, once for each name.
function functionsAt(i) {
  if (!i.who) return [];
  const names = functionNames(i);
  return (names.length ? names : ['']).map((name) => `${name} ${i.who.url ?? ''}`);
}
// Filters that somebody kept can have the words that stood here before the names of Chromium.
const BEFORE = { 2: 'failed', 3: 'cancelled', 7: 'timed out', 20: 'blocked by the browser', 21: 'network changed', 27: 'blocked by its answer', 100: 'connection closed', 101: 'connection reset', 102: 'connection refused', 105: 'name not found', 106: 'offline', 118: 'connection timed out' }; // prettier-ignore
function errorsOf(i) {
  const error = errorOf(i);
  return error ? [error.told, BEFORE[-error.number] ?? ''] : '';
}
const FIELDS = {
  op: (i) => opOf(i),
  kind: (i) => i.kind,
  level: (i) => i.level ?? '',
  api: (i) => (i.kind === 'take' ? reading(i) : ''),
  value: valueOf,
  args: (i) => i.args?.join(' ') ?? '',
  fn: functionNames,
  func: functionsAt,
  script: (i) => i.who?.script ?? i.who?.url ?? '',
  src: (i) => i.who?.url ?? '',
  host: (i) => (i.kind === 'send' ? host(i.url) : (i.domain ?? '')),
  url: (i) => i.url ?? '',
  path: (i) => (i.kind === 'send' ? (URL.parse(i.url)?.pathname ?? '') : ''),
  method: (i) => i.method ?? '',
  type: (i) => i.holds ?? i.type ?? '',
  cat: (i) => i.group ?? '',
  worker: (i) => i.worker ?? '',
  world: (i) => i.world ?? '',
  party: (i) => i.party ?? '',
  error: errorsOf,
  mark: (i) => i.marked ?? '',
};
const NUMBERS = {
  status: (i) => (i.kind === 'send' ? i.status : NaN),
  up: (i) => i.sent,
  down: (i) => (i.received === undefined ? undefined : i.received + (i.missing ?? 0)),
  took: (i) => i.took,
  ms: (i) => i.ms,
  n: (i) => i.count ?? 1,
  pid: (i) => i.pid,
  id: (i) => i.id,
  t: (i, start) => i.at - start,
};
export const NAMES = [...Object.keys(FIELDS), ...Object.keys(NUMBERS)];
export const isNumber = (name) => Object.hasOwn(NUMBERS, name);

const SIZE = { k: 1e3, m: 1e6, s: 1e3 };
function numeric(of, text) {
  if (text.includes(',')) {
    const each = text.split(',').map((one) => numeric(of, one));
    return each.every(Boolean) ? (i, start) => each.some((fits) => fits(i, start)) : undefined;
  }
  if (text === 'none') return (i, start) => (of(i, start) ?? null) === null;
  if (/^[1-5]xx$/i.test(text)) return (i, start) => Math.floor((of(i, start) ?? 0) / 100) === Number(text[0]);
  const [, how = '=', digits, unit] = /^(>=|<=|>|<|=)?(\d+(?:\.\d+)?)(k|m|s)?$/i.exec(text) ?? [];
  if (digits === undefined) return undefined;
  const than = digits * (SIZE[unit?.toLowerCase()] ?? 1);
  const fits = {
    '>': (n) => n > than,
    '<': (n) => n < than,
    '>=': (n) => n >= than,
    '<=': (n) => n <= than,
    '=': (n) => n === than,
  }[how];
  return (i, start) => fits(of(i, start) ?? NaN);
}

function has(of, text) {
  const part = /^\\+=/.test(text) ? text.slice(1) : text;
  const fits = /^=./.test(text) ? (value) => value === text.slice(1) : (value) => value.includes(part);
  return (i) => {
    const value = of(i);
    return Array.isArray(value) ? value.some((v) => fits(String(v).toLowerCase())) : fits(String(value).toLowerCase());
  };
}

const every = (value) => (Array.isArray(value) ? value : [value]).map(String);
const isExactly = (of, text) => (i) => every(of(i)).includes(text);

// The path of a field can hold a `=` in ["quotes"].
const INSIDE = /^([a-z-]+:(?:\["(?:[^"\\]|\\.)*"\]|[^=])+)(?:=(.*))?$/s;
function insideFits(text) {
  const [, path = '', value] = INSIDE.exec(text) ?? [];
  const field = readField(path);
  if (!field) return undefined;
  const name = sayField(field);
  const wanted = value && shownValue(value).toLowerCase();
  const fits = (i) =>
    i.inside?.[name] !== undefined && (wanted ?? i.inside[name].toLowerCase()) === i.inside[name].toLowerCase();
  return { inside: name, fits };
}

// Gives { fits } or { problem }.
function understood(text, isQuoted) {
  const inside = !isQuoted && insideFits(text);
  if (inside) return inside;
  const [, name, exactly, rest] = (!isQuoted && /^([a-z]+)(-is)?:(.+)$/s.exec(text)) || [];
  if (exactly && Object.hasOwn(FIELDS, name)) return { fits: isExactly(FIELDS[name], rest) };
  if (!exactly && name in NUMBERS) {
    const fits = numeric(NUMBERS[name], rest);
    return fits ? { fits } : { problem: `${name}: takes a number such as 200, 4xx or >10k` };
  }
  if (name === 'mark' && rest === '*') return { fits: (i) => !!i.marked };
  if (name === 'error' && rest === '*') return { fits: (i) => !!i.error };
  if (name === 'error' && /^-\d+$/.test(rest)) return { fits: (i) => errorOf(i)?.number === Number(rest) };
  // A number names one script, anything else a part of its address.
  if (name === 'script' && /^\d+$/.test(rest)) return { fits: (i) => i.who?.script === Number(rest) };
  if (name === 'script') return { fits: has(FIELDS.src, rest.toLowerCase()) };
  if (!exactly && name === 'type' && rest.includes(',')) {
    const each = rest
      .toLowerCase()
      .split(',')
      .filter(Boolean)
      .map((one) => has(FIELDS.type, one));
    return { fits: (i) => each.some((fits) => fits(i)) };
  }
  if (!exactly && Object.hasOwn(FIELDS, name ?? '')) return { fits: has(FIELDS[name], rest.toLowerCase()) };
  const [, pattern] = (!isQuoted && /^\/(.+)\/$/s.exec(text)) || [];
  const part = text.toLowerCase();
  if (!pattern) return { fits: wordFits(part) };
  try {
    return { fits: patternFits(new RegExp(pattern, 'i')) };
  } catch (e) {
    return { problem: e.message.replace(/^Invalid regular expression: /, '') };
  }
}

// A quoted text and a /pattern/ keep their spaces. A quote that is still open goes to the end.
const TERM = /(-?)(?:([a-z-]+:)?"((?:\\["\\]|[^"])*)(?:"|$)|(\/(?:\\.|[^\\/])+\/(?=\s|$)|\S+))/g;
/** A text as the filter reads it back, whatever is in it. */
export const quoted = (text) => `"${text.replace(/["\\]/g, '\\$&')}"`;
// The words of a filter: [{ text, value, isNot, isText, fits }], or `problem` in place of `fits` for one that cannot be
// understood. `value` is the word without its minus and quotes. `isText`: all of it stood in quotes.
export function termsOf(query) {
  return [...query.matchAll(TERM)].flatMap(([text, not, name = '', inQuotes, plain]) => {
    const value = plain ?? name + inQuotes.replace(/\\(["\\])/g, '$1');
    const isText = plain === undefined && !name;
    // Only the name of a field so far.
    if (!value || (!isText && /^[a-z-]+:$/.test(value))) return [];
    return [{ text, value, isNot: !!not, isText, ...understood(value, isText) }];
  });
}

/** The fields inside of the requests that a filter needs. */
export const insideOf = (query) => [...new Set(termsOf(query).flatMap((t) => t.inside ?? []))];

// Gives back (item, start of the page) -> whether it fits. What cannot be understood leaves everything as it is.
export function filterOf(query) {
  const terms = termsOf(query).filter((t) => t.fits);
  return (item, start = 0) => terms.every((t) => t.fits(item, start) !== t.isNot);
}
// What the filter field has to hold so that only `value` of this field is left.
export const only = (name, value) => `${name}:${/\s/.test(value) ? quoted(`=${value}`) : `=${value}`}`;
// The recorder's own counter knows the API, thread and world of a call, but not who made it. A space has to stand
// between two terms here: without that, one long word could be split in endlessly many ways.
const COUNTED = /^\s*(-?(api|cat|pid|worker|world):("[^"]*"|\S+)(\s+|$))*$/;
export const isCounted = (query) => COUNTED.test(query);
