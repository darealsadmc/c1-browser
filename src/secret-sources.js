// Collects the secrets of everything an answer can be made of: every saved session, every recording that is named, and
// the browser that is open now. It reads the files itself, so no tool has to remember to say what it opened.
import fs from 'node:fs';
import path from 'node:path';
import { AnswerReader, ANSWER, textOf } from './answers.js';
import { groupOf } from './engine.js';
import { filesOf, findRecording } from './opened.js';
import { Buffer, unpack } from './platform.js';
import { RecordingReader } from './recording.js';
import { SECRET_HEADER } from './secret-headers.js';
import { readTapes } from './tape.js';
import { leaves, textOf as textIn } from './unwrap.js';

const PIECE = 8 << 20;
const MAGIC = 'C1REC';
const KEEPS_VALUES =
  /^(?:Storage\.|CookieStore\.|Document\.cookie$|Window\.name$|IDBObjectStore\.(?:put|add)$|IDBRequest\.result$|IDBCursorWithValue\.value$)/;
const FROM_CACHE = 4; // In the flags of a call
const MORE = 1; // In those of an answer: a stream is read in parts
const INTO_CACHE = /^Cache\.(?:put|add|addAll)$/;
const RESPONSES = 1000; // Made by one page before it puts the first one into a cache
// Of the network. A cache also holds the code and the pictures of a site, which are no secret.
const HAS_VALUES = /^$|\bjson\b|^text\/plain\b/i;
const ANSWERS = { most: 16 << 20, one: 1 << 20 }; // Bytes that are remembered until somebody puts them into a cache
const IS_NAME = /\.keys?$/;
// A page cannot change what the browser answers here.
const IS_BROWSER = /^(?:Worker)?Navigator\.(?:userAgent|appVersion|platform|vendor|language)$/;
const LINES = /^(cookie|set-cookie)$/i;

/** An API whose answers belong to the person, such as "Storage.getItem". Accepts the names of events and of tapes. */
export const isStore = (api) => groupOf(spoken(api)) === 'Storage' && KEEPS_VALUES.test(spoken(api));
const spoken = (api) => api.replace(/\.(?:get|set) /, '.');

const LIVE = 'live';
const tagOf = (files) => (files.length ? path.resolve(files[0]) : undefined);
/**
 * The recordings that `names` stand for, as the values collected from them are marked. A file that is no recording
 * stands for none. The open browser always counts: it is the person's own.
 */
export function tagsOf(store, names, live = []) {
  const all = names.map((name) => {
    const session = /^(\d+)(?::\d+)?$/.exec(name)?.[1];
    if (session) return tagOf(filesOf(store, session)) ?? `session ${session}`;
    return tagOf(namedBy(store, name));
  });
  return [LIVE, tagOf(live), ...all].filter((tag) => tag !== undefined);
}

// A cookie need not have a name. What stands before the first = is then the value itself: base64 that ends in =, or a
// form, whose first field looks like the name of the cookie.
function* valuesOf(pair) {
  const behind = (text) => text.slice(text.indexOf('=') + 1);
  yield behind(pair);
  if (/&[^=&]+=/.test(pair)) yield* pair.split('&').map(behind);
  if (/^[^=]+={1,2}$/.test(pair) && leaves(pair)[0].opened) yield pair;
}

/** Tells `kept(api, value)` what the pages of one recording put into their stores and read from them, call by call. */
class Stores {
  #kept;
  #pages = new Map(); // Page or worker -> its address, and what it has to do with caches
  #open = new Map(); // Requests that go on
  #answers = new Map(); // Address -> the last { bytes, packed } it answered with
  #size = 0;
  #fromCache = new Map(); // Calls that read an answer out of a cache -> the parts of its contents that came by now
  constructor(kept) {
    this.#kept = kept;
  }
  add({ kind, process, stream, realm, fields: f }) {
    const at = `${process}:${stream}:${realm}`;
    if (kind === 'RealmBegin') this.#page(at).url = f.url;
    else if (kind === 'ApiCall') {
      this.#call(f, at);
      if (f.flags & FROM_CACHE && f.edge) this.#fromCache.set(`${process}:${stream}:${f.edge}`, []);
    } else if (kind === 'ApiAnswer') {
      const call = `${process}:${stream}:${f.edge}`;
      const parts = this.#fromCache.get(call);
      if (!(f.flags & MORE)) this.#fromCache.delete(call);
      if (!parts || !f.result) return;
      parts.push(f.value);
      this.#kept('Cache.put', Buffer.isBuffer(f.value) ? textIn(Buffer.concat(parts)) : f.value);
    } else if (kind === 'CookieWrite') this.#cookie(f.value, f.api === 'document.cookie');
    else if (kind === 'CookieOutcome') this.#cookie(f.source ?? f.value, f.source !== undefined);
    else if (kind.startsWith('Network')) this.#network(kind, f);
  }
  #cookie(value, isLine) {
    this.#kept(isLine ? 'Document.set cookie' : 'Document.cookie', value);
  }
  #page(at) {
    if (!this.#pages.has(at)) this.#pages.set(at, { url: undefined, isUsed: false, made: [], wanted: new Set() });
    return this.#pages.get(at);
  }
  #call(f, at) {
    this.#cache(this.#page(at), f);
    if (!f.api) return;
    const api = `${f.api}.${f.name}`;
    if (!isStore(api) || IS_NAME.test(api)) return;
    this.#kept(api, f.value);
    // The first argument is a name, unless it is the value that is set. A database gets the value first, then its key.
    const isDatabase = f.api === 'IDBObjectStore';
    const given = (f.arguments ?? []).slice(isDatabase || /\.set /.test(api) ? 0 : 1, isDatabase ? 1 : undefined);
    for (const { value } of given) this.#kept(api, value);
  }
  // Which response goes into a cache is not recorded. In a page that has one, every text it made a response of counts,
  // and of the network the answers of the addresses that the calls name.
  #cache(page, { api, name, arguments: given = [] }) {
    const isMade = name === 'Response' && (!api || api === name);
    const isStored = INTO_CACHE.test(`${api}.${name}`);
    if (!isMade && !isStored) return;
    page.isUsed ||= isStored;
    if (isMade && typeof given[0]?.value === 'string') page.made.push(given[0].value);
    if (!page.isUsed && page.made.length > RESPONSES) page.made.shift();
    if (page.isUsed) for (const text of page.made.splice(0)) this.#kept('Cache.put', text);
    if (isStored) for (const url of addressesIn(given, page.url)) this.#stored(page, url);
  }
  #stored(page, url) {
    page.wanted.add(url); // Its answer can still be on its way, and the next one goes there as well.
    if (this.#answers.has(url)) this.#cached(this.#answers.get(url));
  }
  #network(kind, f) {
    if (kind === 'NetworkRequest' && f.url) {
      const { urls = [] } = this.#open.get(f.task) ?? {}; // After a redirect it has another address.
      this.#open.set(f.task, { urls: [...urls, plainAddress(f.url)], parts: [], size: 0, type: '', packed: '' });
      return;
    }
    const open = this.#open.get(f.task);
    if (!open) return;
    if (kind === 'NetworkResponse') {
      open.type = /^content-type: *(.*)$/im.exec(f.headers ?? '')?.[1] ?? open.type;
      open.packed = f.encoding ?? open.packed;
    } else if (kind === 'NetworkData' && !(f.flags & 1)) {
      open.size += f.value.length;
      if (open.size <= ANSWERS.one) open.parts.push(Buffer.from(f.value));
    } else if (kind === 'NetworkEnd') {
      this.#open.delete(f.task);
      if (open.parts.length && open.size <= ANSWERS.one && HAS_VALUES.test(open.type)) this.#answered(open);
    }
  }
  #cached({ bytes, packed }) {
    this.#kept('Cache.put', textIn(unpacked(packed, bytes)));
  }
  #answered({ urls, parts, packed }) {
    const answer = { bytes: Buffer.concat(parts), packed };
    if ([...this.#pages.values()].some(({ wanted }) => urls.some((url) => wanted.has(url)))) this.#cached(answer);
    for (const url of urls) {
      this.#forget(url);
      this.#answers.set(url, answer);
      this.#size += answer.bytes.length;
    }
    for (const url of this.#answers.keys()) if (this.#size > ANSWERS.most) this.#forget(url);
  }
  #forget(url) {
    this.#size -= this.#answers.get(url)?.bytes.length ?? 0;
    this.#answers.delete(url);
  }
  /** Nothing more comes, so no answer has to be remembered for later. */
  end() {
    this.#answers.clear();
    this.#open.clear();
    this.#size = 0;
  }
}

const plainAddress = (url) => url.replace(/#.*$/, '');
// put(request, response), add(request) and addAll([request, ...]). An object says its address
// since build 53.
function* addressesIn(given, page) {
  for (const { value, kind } of given) {
    if (typeof value !== 'string' || !value) continue;
    const all = kind === 'json' ? listIn(value) : [value];
    for (const url of all)
      if (typeof url === 'string' && URL.canParse(url, page)) yield plainAddress(new URL(url, page).href);
  }
}
function listIn(text) {
  try {
    return [JSON.parse(text)].flat();
  } catch {
    return []; // Only its beginning was recorded.
  }
}
function unpacked(encodings, bytes) {
  try {
    return encodings
      .split(',')
      .filter(Boolean)
      .reduce((all, encoding) => unpack(encoding, all), bytes);
  } catch {
    return Buffer.alloc(0); // It cannot be read here, so no answer shows its text either.
  }
}

/** What the pages of a recording kept, for a session whose recording can be deleted later. Takes every record once. */
export class StoredValues {
  #found = new Set();
  #stores = new Stores((api, value) => {
    if (typeof value === 'string' && value) this.#found.add(JSON.stringify([api, value]));
  });
  add(record) {
    this.#stores.add(record);
  }
  /** What to add to the settings of the session. */
  keep(store) {
    return this.#found.size ? { stored: store.put(Buffer.from(`[${[...this.#found].join()}]`)) } : {};
  }
}

export class SecretSources {
  #values;
  #named; // Finds passwords by the name of their field, see secrets.js
  #files = new Map(); // The first file of a recording -> how far it was read
  #saved = new Map(); // Saved session -> nothing more is written into it
  constructor(values, named) {
    this.#values = values;
    this.#named = named;
  }

  /** Everything `store` holds, what the arguments of a call name, and `live`: the files the open browser writes. */
  read(store, input, live = []) {
    try {
      for (const { id, ended } of store.all('SELECT id, ended FROM instances')) this.#session(store, id, !!ended);
      this.#from(LIVE, live);
      for (const text of Object.values(input ?? {})) {
        if (typeof text !== 'string') continue;
        const files = namedBy(store, text);
        this.#from(tagOf(files), files);
      }
    } finally {
      this.#values.from = undefined;
    }
  }
  #from(tag, files) {
    this.#values.from = tag;
    this.#recording(files);
  }

  #session(store, id, isOver) {
    if (this.#saved.get(id)) return;
    this.#saved.set(id, isOver);
    const files = filesOf(store, id);
    this.#values.from = tagOf(files) ?? `session ${id}`;
    const [{ cookies, config }] = store.all('SELECT cookies, config FROM instances WHERE id=?', id);
    this.#tape(store, config);
    for (const { value } of JSON.parse(cookies ?? '[]')) this.#values.add(value);
    const sql = 'SELECT url, req_headers, resp_headers, req_body FROM requests WHERE instance=?';
    for (const { url, req_headers: sent, resp_headers: got, req_body: hash } of store.all(sql, id)) {
      this.#named(url ?? '');
      for (const headers of [sent, got])
        for (const [name, v] of Object.entries(JSON.parse(headers ?? '{}'))) this.#header(name, v);
      try {
        if (hash) this.#body(store.get(hash));
      } catch {} // The body is gone, so no answer can hold it either.
    }
    this.#recording(files);
    if (isOver) this.#files.get(files[0])?.stores.end();
  }

  // A capture keeps no recording, only the answers its page was given and what it put into its stores.
  #tape(store, config) {
    const { tape, stored } = JSON.parse(config ?? '{}');
    if (stored) for (const [api, value] of JSON.parse(store.get(stored).toString('utf8'))) this.#kept(api, value);
    if (!tape) return;
    try {
      for (const { apis } of readTapes(store.get(tape)))
        for (const [api, runs] of apis)
          for (const { kind, text } of isStore(api) && !IS_NAME.test(api) ? runs : [])
            if (text && kind !== ANSWER.bytes) this.#kept(api, textOf(kind, text));
    } catch {} // Without the tape no replay can show these answers either.
  }

  // A recording that is still being written is read on from where it ended last time.
  #recording(files) {
    if (!files.length) return;
    const known = this.#files.get(files[0]) ?? {
      reader: new RecordingReader(),
      realms: new Map(),
      sent: new Map(),
      stores: new Stores((api, value) => this.#kept(api, value)),
      at: new Map(),
    };
    this.#files.set(files[0], known);
    for (const file of files) {
      if (!fs.existsSync(file)) continue; // The browser removes its oldest parts.
      const from = known.at.get(file) ?? 0;
      const { size } = fs.statSync(file);
      if (size <= from) continue;
      if (!from && known.at.size) known.reader.nextPart();
      try {
        known.at.set(file, from + this.#file(known, file, from, size));
      } catch {
        known.at.set(file, size); // What nobody can read, no answer can hold.
      }
      // Requests that go on: the answer can already hold what they sent so far.
      for (const parts of known.sent.values()) this.#upload(parts);
    }
  }
  #file(known, file, from, size) {
    const fd = fs.openSync(file);
    let read = 0;
    try {
      while (from + read < size) {
        const piece = Buffer.alloc(Math.min(PIECE, size - from - read));
        const n = fs.readSync(fd, piece, 0, piece.length, from + read);
        if (!n) break;
        read += n;
        for (const r of known.reader.feed(piece.subarray(0, n))) this.#record(known, r);
      }
    } finally {
      fs.closeSync(fd);
    }
    return read;
  }

  #record({ realms, sent, stores }, record) {
    const { kind, process, stream, realm, fields: f } = record;
    stores.add(record);
    if (kind === 'ApiCall') this.#browser(f);
    else if (kind === 'AnswerText' || kind === 'Answers') {
      const at = `${process}:${stream}:${realm}`;
      if (!realms.has(at)) realms.set(at, new AnswerReader());
      if (kind === 'AnswerText') realms.get(at).text(f.object, f.type, f.value ?? Buffer.alloc(0));
      else this.#answers(realms.get(at), f.value);
    } else this.#network(sent, kind, f);
  }
  #network(sent, kind, f) {
    if (kind === 'NetworkRequest' || kind === 'NetworkResponse') {
      if (f.url) this.#named(f.url);
      for (const line of (f.headers ?? '').split('\n'))
        this.#header(line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2));
    } else if (kind === 'NetworkData' && f.flags & 1) {
      const parts = sent.get(f.task) ?? [];
      parts.push(Buffer.from(f.value));
      sent.set(f.task, parts);
    } else if (kind === 'NetworkEnd') {
      this.#upload(sent.get(f.task));
      sent.delete(f.task);
    } else if (kind === 'SocketData' && f.flags & 1) this.#body(f.value);
  }
  #upload(parts) {
    if (parts?.length) this.#body(Buffer.concat(parts));
  }
  #browser({ api, name, value }) {
    if (api && IS_BROWSER.test(spoken(`${api}.${name}`)) && typeof value === 'string') this.#values.addBrowser(value);
  }
  #answers(reader, packed) {
    if (!packed) return;
    try {
      for (const { api, kind, text } of reader.read(packed)) {
        if (text && kind !== ANSWER.bytes && isStore(api) && !IS_NAME.test(api)) this.#kept(api, textOf(kind, text));
      }
    } catch {} // Part of it was lost. Whoever reads the recording says so.
  }
  #kept(api, value) {
    if (typeof value !== 'string') return;
    if (/^Document\./.test(api)) this.#cookie(value, /set /.test(api));
    else this.#values.add(value);
  }
  // One cookie with its attributes, the value alone, or all cookies of a page.
  #cookie(text, isLine) {
    if (typeof text !== 'string') return;
    const pairs = isLine ? [text.split(';')[0].trim()] : text.split('; ');
    for (const pair of pairs) for (const value of valuesOf(pair)) this.#values.add(value);
  }
  #header(name, value) {
    if (!name || !SECRET_HEADER.test(name) || typeof value !== 'string') return;
    if (LINES.test(name)) {
      for (const line of value.split('\n')) this.#cookie(line, /^set/i.test(name));
      return;
    }
    const [, scheme, rest] = /^(\w+) +(.+)$/.exec(value) ?? [];
    this.#values.add(rest ?? value);
    if (/^basic$/i.test(scheme))
      this.#values.addNamed(Buffer.from(rest, 'base64').toString('utf8').split(':').slice(1).join(':'));
  }
  #body(bytes) {
    const text = textIn(plainOf(bytes));
    if (text) this.#named(text);
  }
}

// Sites pack bodies with CompressionStream.
function plainOf(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  try {
    return unpack('gzip', bytes);
  } catch {
    return bytes; // Only the first part of it is there yet.
  }
}

// The files of a recording that an argument names. "7:3" is a script of recording 7.
function namedBy(store, text) {
  if (text === 'live') return [];
  return [text, text.replace(/:\d+$/, '')].flatMap((name) => {
    try {
      return findRecording(store, name).files.filter(isRecording);
    } catch {
      return [];
    }
  });
}
function isRecording(file) {
  const fd = fs.openSync(file);
  try {
    const head = Buffer.alloc(MAGIC.length);
    fs.readSync(fd, head, 0, head.length, 0);
    return head.toString('latin1') === MAGIC;
  } finally {
    fs.closeSync(fd);
  }
}
