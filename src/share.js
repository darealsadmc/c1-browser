// Makes a recording that can be given away: what code ran, what it called and whom it wrote to, without what a person
// typed, got, stored or was told.
//
// Nothing is kept because it looks harmless. A kind of record and a field are kept only if they are named here, so what
// is recorded one day and forgotten here is left out. Behind that stands a second rule: a secret that is known from the
// recording is looked for in everything that was kept, in every spelling, and at the end once more in the whole file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Buffer } from './platform.js';
import { textsIn } from './console-lines.js';
import { isKnownWord } from './own-words.js';
import { EMPTY, MAGIC, recordBytes } from './record-writer.js';
import { RecordingReader } from './recording.js';
import { SecretSources } from './secret-sources.js';
import { isOrdinary, SecretValues } from './secret-values.js';
import { learnNamed } from './secrets.js';
import { BROWSER, LANGUAGE } from './standard.js';
import { leaves } from './unwrap.js';

export const REMOVED = '<removed>';
const PIECE = 8 << 20;
const OVERLAP = 1 << 16; // More than the longest secret

const PLACE = ['script', 'line', 'column', 'function', 'offset', 'end', 'stack', 'count', 'total', 'cause', 'task'];
const REALM = ['type', 'frame', 'top', 'parentStream', 'parentRealm', 'path', 'world', 'flags', 'version'];
const NET = ['task', 'request', 'process', 'type', 'result', 'method', 'encoding', 'offset', 'total', 'count', 'flags'];
// What is kept of each kind, by the names of fields. `address`, `code` and the others below say how.
const KEPT = {
  StreamBegin: [...REALM, 'result', 'count'],
  StreamEnd: ['count', 'result'],
  RealmBegin: [...REALM, 'url', 'origin', 'cause'],
  RealmEnd: ['type', 'frame'],
  RingEnd: ['count', 'total', 'result'],
  ProcessGone: ['result'],
  PageClosed: ['frame'],
  Cause: [...PLACE, 'type', 'name', 'edge', 'path', 'api'],
  Run: [...PLACE, 'type', 'name'],
  ScriptCompiled: [...PLACE, 'type', 'url', 'source', 'parentRealm', 'native', 'result'],
  ScriptSeen: ['script', 'url'],
  FunctionSeen: [...PLACE, 'name'],
  ApiCall: [...PLACE, 'api', 'name', 'value', 'valueKind', 'arguments', 'before', 'native'],
  Counts: ['total', 'count', 'offset'],
  RequestStart: [...PLACE, 'name', 'url', 'frame'],
  CookieWrite: [...PLACE, 'api', 'name', 'value', 'result'],
  CookieOutcome: ['name', 'result', 'reason', 'request', 'process', 'url'],
  MessageSend: [...PLACE, 'edge', 'api', 'value', 'valueKind', 'type'],
  MessageReceive: [...PLACE, 'edge', 'api', 'type'],
  Console: [...PLACE, 'type', 'name', 'edge', 'flags', 'arguments'],
  WasmCall: [...PLACE, 'type', 'module', 'api', 'name', 'value', 'valueKind', 'arguments', 'result'],
  NetworkRequest: [...NET, 'url', 'headers'],
  NetworkResponse: [...NET, 'headers'],
  NetworkData: [...NET, 'value'],
  NetworkEnd: [...NET],
  SocketData: [...NET, 'channel', 'value'],
};
// Whatever is not here and no number is taken for a name.
const HOW = {
  arguments: 'arguments',
  headers: 'headers',
  origin: 'address',
  source: 'code',
  stack: 'as it is',
  url: 'address',
  value: 'value',
};
// Fields of a Counts record that are lists of numbers in bytes. A Run has its name in bytes.
const PACKED = { Counts: ['total', 'count'] };
const HEADERS = /^(?:content-type|content-encoding|content-length|cache-control|sec-fetch-(?:mode|site|dest))$/i;
const NAME = /^[\w$ .:<>()#[\]/,*-]{0,120}$/;
const IN_TEXT = /(?:https?|wss?):\/\/[^\s"'<>()[\]]+/gi;

// A part of a path can belong to one visitor: a number, a name, the token of a link that resets a password. It stays
// only if it is made of words that C1 knows and short numbers, such as `jquery-3.7.1.min.js` or `api_v2`. More than
// four digits have to be a date or a version. Random letters can be a known word by accident, and so can a name, so
// whoever gives the recording away is shown every address that is left.
const KNOWN = 2 / 3; // Of the words of a part. With fewer, codes in groups such as `sor-tbvf-oqy` stay more often
const WORD = /^(?:[a-z]+|[A-Z]?[a-z]+(?:[A-Z][a-z]{2,})*|[A-Z]{1,12}|[a-z]{1,8}\d{1,3}|\d{1,4})$/;
const LONGEST_WORD = 20;
const NOT_SPOKEN = /[bcdfghjklmnpqrstvwxz]{6}/i; // No vowel for so long
const isWord = (word) => word.length <= LONGEST_WORD && WORD.test(word) && !NOT_SPOKEN.test(word);
const DATE_OR_VERSION = /(?:19|20)\d\d([-_.])[01]\d\1[0-3]\d(?!\d)|(?<![\d.])\d{1,2}(?:\.\d{1,2}){1,2}(?!\.?\d)/g;
// Words of addresses that C1 itself hardly says.
const OF_ADDRESSES = new Set(
  `ajax api app assets async auth beacon blog bundle cdn cgi chl chunk collect common config core css dist en es fonts
  home icons images img index js jquery json lib login main media min news npm orchestrate page pages platform prod public
  react search shop static style styles svg test turnstile umd user users util utils vendor vue web www`.split(/\s+/),
);
const isKnown = (word) => {
  const letters = /^[a-z]+/i.exec(word)[0];
  if (letters.length === 1) return word.length < 4; // v2
  return (letters.match(/[A-Z]?[a-z]+|[A-Z]+/g) ?? []).some(
    (w) => OF_ADDRESSES.has(w.toLowerCase()) || (w.length > 2 && isKnownWord(w)),
  );
};
/** Whether a part of a path can stay in a recording that is given away. */
export function isOrdinaryPart(part) {
  const pieces = part.split(/[-_.~]/).filter(Boolean);
  if (!pieces.every(isWord)) return false;
  if (part.replace(DATE_OR_VERSION, '').replace(/\D/g, '').length > 4) return false;
  const words = pieces.filter((piece) => /[a-z]/i.test(piece));
  // `v2` is a version, `r8-h6-a1-j8` is a code.
  if (words.filter((word) => /^[a-z]\d+$/i.test(word)).length > 1) return false;
  return words.filter(isKnown).length >= words.length * KNOWN;
}
const partsOf = (url) => new URL(url).pathname.split('/');
const LEAST = 4;
const TELLING = 8; // A shorter spelling turns up by accident
const LONGEST = 2048;

const isAddress = (url) => /^(?:https?|wss?):/i.test(url) && URL.canParse(url);
const withoutHash = (url) => String(url).split('#')[0];

/**
 * Turns records into ones that can be given away. `secrets` are looked for everywhere, also in code; what else was
 * taken out is looked for in names and addresses. `keep` are numbers of scripts whose text stays although it came
 * from inside a page.
 */
export class Sharer {
  #removed = new SecretValues();
  #pages = new Set();
  #texts = new Map(); // A text that was taken out -> its number
  #parts = new Map(); // The same for a part of a path
  addresses = new Set();
  counts = { records: 0, kept: 0, values: 0, code: 0 };
  hosts = new Set();
  scripts = [];
  constructor(secrets, { keep = [] } = {}) {
    this.secrets = secrets;
    this.keep = new Set(keep);
  }

  /** The first time through: everything that will be taken out. */
  learn({ kind, fields }) {
    if (kind === 'RealmBegin') this.#pages.add(withoutHash(fields.url));
    // What is taken out of an address can stand in a name as well.
    for (const [name, held] of Object.entries(fields)) {
      if (HOW[name] !== 'address' || typeof held !== 'string' || !isAddress(held)) continue;
      for (const part of partsOf(held)) if (!isOrdinaryPart(part)) this.#removed.add(part);
    }
    const isValue = (name) => !KEPT[kind]?.includes(name) || ['value', 'arguments'].includes(name);
    for (const [name, held] of Object.entries(fields)) {
      if (!isValue(name) || name === 'source') continue;
      const values =
        name === 'arguments' ? held.flatMap(({ value, kind }) => [value, ...textsIn(value, kind)]) : [held];
      for (const value of values) if (typeof value === 'string' && value.length < 4096) this.#removed.add(value);
    }
  }

  /** What is left of a record. A kind that is not kept leaves its number, so that nothing looks lost. */
  share(record) {
    const { kind, fields } = record;
    this.counts.records++;
    if (!KEPT[kind]) return { ...record, kind: EMPTY, fields: {} };
    this.counts.kept++;
    const out = {};
    for (const name of KEPT[kind]) {
      if (fields[name] === undefined || fields[name] === null) continue;
      const how = PACKED[kind]?.includes(name) ? 'numbers' : (HOW[name] ?? 'name');
      const left = this.#field(how, fields[name], record);
      if (left !== undefined) out[name] = left;
    }
    return { ...record, fields: out };
  }

  #field(how, held, record) {
    if (how === 'as it is') return held;
    if (how === 'numbers') return this.#isClean(held) ? held : undefined;
    if (how === 'value') return this.#value(held, record);
    if (how === 'arguments') {
      return held.map(({ value, kind }) => ({
        value: this.#value(value, record),
        kind: this.#text(String(kind ?? '')),
      }));
    }
    if (typeof held === 'number' || typeof held === 'bigint') return held;
    const text = Buffer.isBuffer(held) && how === 'name' ? held.toString('utf8') : held;
    if (how === 'code') return this.#code(text, record.fields);
    if (typeof text !== 'string') return undefined;
    if (how === 'address') return this.#address(text);
    if (how === 'headers') return this.#headers(text);
    const name = this.#text(text.replace(IN_TEXT, (url) => this.#address(url)));
    const left = NAME.test(name) ? name : REMOVED;
    return Buffer.isBuffer(held) ? Buffer.from(left) : left;
  }

  #value(value, { kind, fields }) {
    this.counts.values++;
    // As many bytes as were sent or got, so that every size stays true.
    if (Buffer.isBuffer(value)) return Buffer.alloc(value.length, '-');
    // The name of a cookie, as the page wrote it.
    if (kind === 'CookieWrite' && fields.api === 'document.cookie') {
      return `${this.#field('name', String(value).split('=')[0].trim(), {})}=${REMOVED}`;
    }
    if (typeof value !== 'string' || value.length < TELLING) return REMOVED;
    // The same long text gets the same number, so that one can see it again in another place.
    if (!this.#texts.has(value)) this.#texts.set(value, this.#texts.size + 1);
    return `<removed ${this.#texts.get(value)}>`;
  }

  #isClean(held) {
    return typeof held !== 'string' && (!Buffer.isBuffer(held) || !this.leftIn(held));
  }

  // The secrets that are known, and what else was taken out.
  #text(text) {
    return this.#removed.hide(
      this.secrets.hide(text, () => REMOVED),
      () => REMOVED,
    );
  }

  // Without what stands behind ? and #, and without parts that belong to one visitor.
  #address(text) {
    if (!isAddress(text)) return `${/^[\w-]{1,20}:/.exec(text)?.[0] ?? ''}${REMOVED}`;
    const { protocol, host, search, hash } = new URL(text);
    this.hosts.add(this.#text(host));
    const parts = partsOf(text).map((part) => {
      if (isOrdinaryPart(part) && this.#text(part) === part) return part;
      // The same part gets the same number, so that one can see it again.
      if (!this.#parts.has(part)) this.#parts.set(part, this.#parts.size + 1);
      return `removed-${this.#parts.get(part)}`;
    });
    const place = this.#text(`${protocol}//${host}`);
    const end = `${search && '?removed'}${hash && '#removed'}`;
    const left = `${place}${parts.join('/')}`;
    // A secret with a slash in it is in none of the parts alone.
    const address = this.#text(left) === left ? left : `${place}/removed`;
    this.addresses.add(address);
    return `${address}${end}`;
  }

  #headers(text) {
    const lines = text.split('\n').filter(Boolean);
    const left = lines.map((line) => {
      const [, name, value] = /^([^:]+): ?(.*)$/.exec(line) ?? [];
      if (!name) return REMOVED;
      return `${this.#text(name)}: ${HEADERS.test(name) ? this.#text(value) : REMOVED}`;
    });
    return left.map((line) => `${line}\n`).join('');
  }

  // Only files that anybody can fetch. What stands in a page or was made while it ran can have been made for a person.
  // Secrets in it are written over, so that every place in the code stays where it was.
  #code(source, { script, type, url = '', line, column }) {
    const isFile = !type && isAddress(url) && !line && !column && !this.#pages.has(withoutHash(url));
    const about = { script, url: this.#address(url), size: source.length };
    if ((!isFile && !this.keep.has(script)) || typeof source !== 'string') {
      this.counts.code++;
      this.scripts.push({ ...about, isKept: false });
      return undefined;
    }
    const left = this.secrets.hide(source, (length) => 'x'.repeat(length));
    this.scripts.push({ ...about, isKept: true, changed: left !== source });
    return left;
  }

  /** Whether a finished recording still holds a secret. */
  leftIn(bytes) {
    const holds = (text) => this.secrets.hide(text, () => '') !== text;
    for (let at = 0; at === 0 || at < bytes.length; at += PIECE) {
      const piece = bytes.subarray(at, at + PIECE + OVERLAP);
      if (holds(piece.toString('latin1')) || holds(piece.toString('utf8'))) return true;
      for (const from of [piece, piece.subarray(1)]) {
        if (holds(from.subarray(0, from.length & ~1).toString('utf16le'))) return true;
      }
    }
    return false;
  }
}

// The raw records of files, one by one, so that lost ones stay visible.
function* recordsOf(files) {
  const reader = new RecordingReader();
  for (const [n, file] of files.entries()) {
    if (n) reader.nextPart();
    reader.feed(MAGIC);
    let rest = Buffer.alloc(0);
    const fd = fs.openSync(file);
    try {
      let from = 0;
      for (;;) {
        const piece = Buffer.alloc(PIECE);
        const size = fs.readSync(fd, piece, 0, PIECE, from);
        if (!size) break;
        let bytes = Buffer.concat([rest, piece.subarray(0, size)]);
        if (!from) {
          if (!bytes.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error(`${file} is no C1 recording`);
          bytes = bytes.subarray(MAGIC.length);
        }
        from += size;
        let at = 0;
        while (bytes.length - at >= 40 && bytes.length - at >= 8 + bytes.readUInt32LE(at)) {
          const end = at + 8 + bytes.readUInt32LE(at);
          const [whole] = reader.feed(bytes.subarray(at, end));
          yield whole ?? partOf(bytes, at);
          at = end;
        }
        rest = Buffer.from(bytes.subarray(at));
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}
// A piece of a long value. The value is written whole, and the piece leaves its number.
const partOf = (bytes, at) => ({
  kind: EMPTY,
  process: bytes.readUInt32LE(at + 8),
  sequence: bytes.readBigUInt64LE(at + 16),
  time: bytes.readBigUInt64LE(at + 24),
  stream: bytes.readUInt32LE(at + 32),
  realm: bytes.readUInt32LE(at + 36),
  fields: {},
});

// Spellings that src/spellings.js does not read, because an answer to an agent hardly has them. Each is then looked for
// in all the ways it does read, so base64 of base32 is among them.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  const bits = [...bytes].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  return bits.replace(/.{1,5}/g, (five) => LETTERS[Number.parseInt(five.padEnd(5, '0'), 2)]);
}
function* spellingsOf(value) {
  yield value.replace(/[a-z]/gi, (c) => String.fromCharCode(c.charCodeAt(0) + (c.toLowerCase() < 'n' ? 13 : -13)));
  yield base32(Buffer.from(value));
}
// Letters one by one: s e c r e t, "s","e","c" and 's' + 'e' + 'c'
const ONE_BY_ONE = /[^](?=( ?[-,] ?| |(["'`]) ?[+,] ?\2)[^])(?:\1[^]){7,}/g;
// A sentence, a line of a log or code can have a token in it. Whoever gives a recording away would rather lose a
// word too many than a token, but names such as Float32Array have to stay, or no code is left to read.
const APART = /[\s"'`<>(){}[\],;=&|:!?*]+/;
const LEAST_TOKEN = 12;
const WORDS = /[A-Z]?[a-z]+|[A-Z]+/g;
const VERSION = /(?<![\d.])\d{1,4}(?:\.\d{1,4})+(?![\d.])/g;
const isName = (name) => BROWSER.has(name) || LANGUAGE.has(name);
function isToken(piece) {
  if (piece.length < LEAST_TOKEN || piece.length > LONGEST || isOrdinary(piece)) return false;
  if (piece.split('.').every(isName)) return false;
  const rest = piece.replace(VERSION, '');
  const digits = rest.replace(/\D/g, '').length;
  const letters = rest.replace(/[^a-z]/gi, '').length;
  if (!digits && !NOT_SPOKEN.test(rest)) return false;
  // With so few digits a long word counts as one that is spoken, as in WebGL2RenderingContext.
  const isSpoken = (word) => (word.length > 2 && isKnown(word)) || (digits < 3 && /[a-z]{3}$/.test(word));
  const known = (rest.match(WORDS) ?? []).filter(isSpoken);
  return digits > 4 || known.join('').length < letters * KNOWN;
}
const tokensIn = (text) => (APART.test(text) ? text.split(APART).filter(isToken) : []);

class EverySpelling extends SecretValues {
  #opened = new Set(); // Pages read the same large value again and again.
  add(value) {
    super.add(value);
    if (typeof value !== 'string' || this.#opened.has(value)) return;
    this.#opened.add(value);
    // No secret is that long, but a long value can hold one.
    const isSecret = ({ length }) => length >= TELLING && length <= LONGEST;
    for (const { text, opened } of leaves(value, undefined, Infinity)) {
      if (isSecret(text) && !isOrdinary(text)) this.#all(text);
      if (!opened) for (const token of tokensIn(text)) this.addNamed(token);
    }
  }
  addNamed(value) {
    super.addNamed(value);
    if (typeof value === 'string' && value.length >= LEAST && value.length <= LONGEST) this.#all(value);
  }
  hide(text, put) {
    const out = super.hide(text, put);
    return out.replace(ONE_BY_ONE, (run, between) => {
      let letters = '';
      for (let at = 0; at < run.length; at += 1 + between.length) letters += run[at];
      return super.hide(letters, put) === letters ? run : put(run.length);
    });
  }
  #all(value) {
    for (const spelling of spellingsOf(value)) if (spelling.length >= TELLING) super.addNamed(spelling);
  }
}

// Names that are in many paths and messages of this computer.
function ownNames() {
  const { username, homedir } = os.userInfo();
  return [username, os.hostname(), path.basename(homedir)].filter((name) => name.length >= LEAST);
}

/** Writes `to` from the files of a recording. `hide` are texts that must not be in it, such as a name. */
export function shareRecording(files, to, { hide = [], keep } = {}) {
  if (fs.existsSync(to)) throw new Error(`${to} exists already`);
  const short = hide.find((text) => text.length < LEAST);
  if (short) throw new Error(`"${short}" is too short to look for; at least ${LEAST} characters`);
  const secrets = new EverySpelling();
  new SecretSources(secrets, (text) => learnNamed(secrets, text)).read({ all: () => [] }, {}, files);
  for (const text of [...hide, ...ownNames()]) secrets.addNamed(text);
  const sharer = new Sharer(secrets, { keep });
  for (const record of recordsOf(files)) sharer.learn(record);
  const out = Buffer.concat([MAGIC, ...recordsOf(files).map((record) => recordBytes(sharer.share(record)))]);
  if (sharer.leftIn(out)) throw new Error('A secret was still in it, so nothing was written. Please report this');
  fs.writeFileSync(to, out, { flag: 'wx' });
  return {
    ...sharer.counts,
    bytes: out.length,
    hosts: [...sharer.hosts].sort(),
    addresses: [...sharer.addresses].sort(),
    scripts: sharer.scripts,
  };
}

/** What was made, in lines for the person who gives it away. */
export function tellShared({ records, kept, values, bytes, hosts, addresses, scripts }) {
  const nameOf = ({ script, url, size }) => `    ${script}  ${url || '(no address)'}  ${size} characters`;
  const [stay, gone] = [true, false].map((isKept) => scripts.filter((script) => script.isKept === isKept));
  const changed = stay.filter((script) => script.changed).length;
  return [
    `${kept} of ${records} records are kept, ${Math.ceil(bytes / 1024)} KB. ${values} values were taken out.`,
    'What was sent and got is gone, so "follow" finds nothing in the copy; "events" and "why" work.',
    'Known secrets were looked for in every spelling and none is left. Texts nobody marked as secret can still stand',
    'in the code that is kept, and the addresses say where you were. Read both before you give it away:',
    `  hosts: ${hosts.join(', ') || 'none'}`,
    '  addresses as they are in the copy, each part that is no word or short number was taken out:',
    ...addresses.map((address) => `    ${address}`),
    `  code that is kept${changed ? ` (${changed} with secrets written over)` : ''}:`,
    ...stay.map(nameOf),
    '  code that was left out, because it stands in a page or was made while it ran (--keep with its number keeps it):',
    ...gone.map(nameOf),
  ];
}
