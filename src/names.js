// How numbers, places in code and events are written, the same on the C1 page, in exports and for agents. Only text,
// in no language of
// this computer.
import { NET_ERRORS } from './net-errors.js';

export const bytes = (n) => {
  if (n < 1000) return `${n} B`;
  return n < 1e6 ? `${(n / 1e3).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`;
};
export const millis = (n) => {
  if (!n) return '0 ms';
  if (n < 1) return `${n.toFixed(2)} ms`;
  return n < 1000 ? `${n.toFixed(n < 10 ? 1 : 0)} ms` : `${(n / 1000).toFixed(1)} s`;
};
export const count = (n) =>
  n < 10000
    ? n.toLocaleString('en')
    : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const plural = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
// Since the page began, the way a trace says it.
export const since = (at, start, digits = 4) => (Math.max(0, at - start) / 1000).toFixed(digits);

export function host(url) {
  if (url?.startsWith('webrtc:')) return 'webrtc';
  try {
    return new URL(url).host || url.slice(0, 40);
  } catch {
    return url || '';
  }
}
// Code without an address is named the way DevTools does it.
export function file(url, script) {
  if (!url) return `VM${script ?? '?'}`;
  try {
    const u = new URL(url);
    if (u.protocol === 'blob:') return `${new URL(u.pathname).host}/blob ${u.pathname.split('/').at(-1).slice(0, 8)}`;
    if (!u.protocol.startsWith('http')) return url.slice(0, 60);
    return u.pathname === '/' ? u.host : `${u.host}${u.pathname}`;
  } catch {
    return url;
  }
}
// Two lines for a script: its own name, and where it came from.
export function nameAndPlace(url, script) {
  const whole = file(url, script);
  const cut = whole.replace(/\/$/, '').lastIndexOf('/');
  return cut < 0 ? [whole, ''] : [whole.slice(cut + 1), whole.slice(0, cut)];
}
// Two lines for code, with one name in every view: a script inside HTML by where it begins, one that was made at run
// time by its number and who made it. The arguments are a script of a session.
const INLINE = '(inline)';
export function codeName({ id, url, kind, inline, line, column, maker }) {
  if (inline) return [`${INLINE}:${line + 1}:${column + 1}`, file(url)];
  if (url || !maker) return nameAndPlace(url, id);
  return [file(url, id), `${kind === 'eval' ? 'eval' : 'compiled'} by ${place(maker)}`];
}
// The code a function belongs to, without its place.
export const fileOf = (who) => (who.inline ? `${INLINE} ${file(who.url)}` : file(who.url, who.script));
// The standard names of codes. A recording has only the number: HTTP/2 and 3 send no name.
const CODES = `100 Continue,101 Switching Protocols,103 Early Hints,200 OK,201 Created,202 Accepted,
203 Non-Authoritative Information,204 No Content,205 Reset Content,206 Partial Content,300 Multiple Choices,
301 Moved Permanently,302 Found,303 See Other,304 Not Modified,307 Temporary Redirect,308 Permanent Redirect,
400 Bad Request,401 Unauthorized,402 Payment Required,403 Forbidden,404 Not Found,405 Method Not Allowed,
406 Not Acceptable,407 Proxy Authentication Required,408 Request Timeout,409 Conflict,410 Gone,411 Length Required,
412 Precondition Failed,413 Content Too Large,414 URI Too Long,415 Unsupported Media Type,416 Range Not Satisfiable,
417 Expectation Failed,421 Misdirected Request,422 Unprocessable Content,423 Locked,424 Failed Dependency,425 Too Early,
426 Upgrade Required,428 Precondition Required,429 Too Many Requests,431 Request Header Fields Too Large,
451 Unavailable For Legal Reasons,500 Internal Server Error,501 Not Implemented,502 Bad Gateway,503 Service Unavailable,
504 Gateway Timeout,505 HTTP Version Not Supported,507 Insufficient Storage,508 Loop Detected,
511 Network Authentication Required`;
const CODE_NAMES = new Map(CODES.split(/,\s*/).map((one) => [Number(one.slice(0, 3)), one]));
const ERROR_NUMBERS = new Map([...NET_ERRORS].map(([number, name]) => [name, number]));
/**
 * The network error of a request: { name, told, number }. `told` is what agents and files get: net::ERR_FAILED. Our
 * recorder writes the number, and the debugging interface the name or one of its own words, which stays as it is.
 */
export function errorOf({ error }) {
  if (!error) return undefined;
  const given = Number(/^net error -(\d+)$/.exec(error)?.[1]);
  const name = NET_ERRORS.get(given) ?? /^net::ERR_(\w+)/.exec(error)?.[1];
  const number = given || ERROR_NUMBERS.get(name);
  return {
    name: name ? `ERR_${name}` : error,
    told: name ? `net::ERR_${name}` : error,
    number: number && -number,
  };
}
/** The name of an error in a narrow column: cut in the middle, and never so that another name could be meant. */
export function shortError(name, most) {
  if (name.length <= most) return name;
  const bare = name.replace(/^ERR_/, '');
  for (let end = most - 5; end < bare.length - 4; end++) {
    const [front, back] = [bare.slice(0, 4), bare.slice(-end)];
    if (![...ERROR_NUMBERS.keys()].some((one) => one !== bare && one.startsWith(front) && one.endsWith(back)))
      return `${front}…${back}`;
  }
  return bare;
}
/**
 * What came back for a request. A code and an error can both be there: an answer that the page was not given, or that
 * broke off. `code`: for a narrow column. `state`: 1xx to 5xx, error, pending or unfinished. `text`, `told` and `full`:
 * both in short, as agents get it, and with the name of the code; empty when nothing came.
 */
export function answerOf(item) {
  const { status, unfinished } = item;
  const error = errorOf(item);
  const without = error ? 'error' : unfinished ? 'unfinished' : 'pending';
  const all = (...parts) => [...parts, unfinished && 'not ended'].filter(Boolean);
  return {
    code: String(status || (error?.name ?? (without === 'pending' ? '…' : '—'))),
    state: status ? `${Math.floor(status / 100)}xx` : without,
    error,
    text: all(status, error?.name).join(' '),
    told: all(status, error?.told).join(' '),
    full: all(CODE_NAMES.get(status) ?? status, error?.name).join(' · '),
  };
}
const spoken = (name) =>
  name
    .replace(/^V8/, '')
    .replace(/_(AttributeGetter|Method|Constructor|AttributeSetter)$/, '')
    .replaceAll('_', '.');
// What a call gave back, when it gave something back.
export const valueOf = (item) => (item.value === undefined || item.value === 'undefined' ? '' : String(item.value));
export const reading = (item) => (item.how ? item.name : spoken(item.name));
const lastPart = (url) => (/^https?:/.test(url ?? '') ? nameAndPlace(url)[0] : null);
// chunk.js:1:246220
export const spot = (who) =>
  who
    ? `${who.inline ? INLINE : (lastPart(who.url) ?? file(who.url, who.script))}${who.line ? `:${who.line}:${who.column ?? 0}` : ''}`
    : '';
// The names somebody gave to functions, for whoever shows them: number of the script and where the function begins.
let given = new Map();
const placeOf = (script, start) => `${script} ${start}`;
/** functions: [{ script, start, name }] */
export function setGiven(functions) {
  const next = new Map(functions.map(({ script, start, name }) => [placeOf(script, start), name]));
  if (next.size !== given.size || [...next].some(([at, name]) => given.get(at) !== name)) given = next;
}
/** Another object after every change and only then, because what was worked out with the old one is thrown away. */
export const givenNames = () => given;
export const givenTo = (script, start) => given.get(placeOf(script, start));
export const fnOf = (who) =>
  who ? (given.size && who.range && givenTo(who.script, who.range[0])) || who.fn || '(anonymous)' : '';
export const place = (who) => (who ? `${fnOf(who)} ${spot(who)}` : '');

const HOW = {
  read: 'get',
  'read by name': 'get by name',
  'read by index': 'get by index',
  'set by name': 'set by name',
  'deleted by name': 'delete by name',
  called: 'call',
  set: 'set',
  'added a': 'listen',
  'took away the': 'unset',
  'was answered': 'resolve',
  'was refused': 'reject',
};
const OP = {
  run: () => 'run',
  take: (i) => HOW[i.how] ?? i.how ?? 'get',
  send: (i) => i.method,
  store: (i) => (i.removes ? 'del cookie' : 'cookie'),
  message: (i) => (i.how === 'sent' ? 'post' : 'recv'),
  wasm: (i) => (i.how === 'called into' ? 'js→wasm' : 'wasm→js'),
  pause: () => 'break',
  crash: () => 'crash',
  agent: () => 'agent',
  console: (i) => i.level,
};
export const opOf = (item) => OP[item.kind](item);
const wrote = (i) => (['uncaught', 'rejected'].includes(i.name) ? i.name : `console.${i.name}`);
const TARGET = {
  run: (i) => fnOf(i.who),
  take: (i) =>
    reading(i)
      .replace(/^listener for (.+)$/, 'addEventListener("$1")')
      .replace(/^handler for (.+)$/, 'on$1'),
  send: (i) => file(i.url),
  store: (i) => i.name || '(empty name)',
  message: (i) => i.name || (i.how === 'sent' ? 'postMessage' : 'onmessage'),
  wasm: (i) => i.name,
  pause: (i) => i.name,
  crash: (i) => i.name,
  agent: (i) => i.name,
  console: wrote,
};
export const targetOf = (item) => TARGET[item.kind](item);
export const say = (item) => `${opOf(item)} ${targetOf(item)}`;

const MOST = 60; // Letters of an argument in a cell
const short = (text) => (text.length > MOST ? `${text.slice(0, MOST - 1)}…` : text);
const args = (i) => (i.args?.length ? `(${i.args.map((a) => short(String(a))).join(', ')})` : '');
const gave = (i) => [args(i), i.threw ? 'throws' : valueOf(i)].filter(Boolean).join(' → ');
// Everything about an item that fits in one cell.
const RESULT = {
  run: (i) => `${millis(i.ms)}${i.count > 1 ? ` in ${count(i.count)} calls` : ''}`,
  take: gave,
  send: (i) =>
    [
      answerOf(i).text || 'pending',
      i.holds,
      i.sent ? `↑${bytes(i.sent)}` : '',
      i.received ? `↓${bytes(i.received)}` : '',
    ]
      .filter(Boolean)
      .join('  '),
  store: (i) =>
    [
      `${i.size ?? 0} B`,
      i.domain,
      i.httpOnly && 'HttpOnly',
      i.by === 'server' ? 'Set-Cookie' : i.by === 'unknown' ? 'writer not known' : i.api,
      i.refused && `rejected ${i.because ?? ''}`,
    ]
      .filter(Boolean)
      .join('  '),
  message: valueOf,
  wasm: (i) => [gave(i), i.memory?.text && JSON.stringify(i.memory.text)].filter(Boolean).join('  '),
  pause: (i) => (i.over ? 'resumed' : 'paused'),
  crash: (i) => [i.because, i.code].filter((x) => x !== undefined).join('  '),
  agent: (i) => i.value ?? '',
  console: valueOf,
};
export const resultOf = (item) => String(RESULT[item.kind](item) ?? '');
