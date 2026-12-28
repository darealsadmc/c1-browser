// Where the things a site read end up: in a request, a cookie or a message, as they are, inside something longer, or as a digest.
// This compares values, it does not follow them through the code. The same value in both places is a strong hint, not a proof, so values
// that turn up everywhere, such as 8 or "true", only count when the field has the name of what was read.
import { digests, looksLikeDigest } from './digests.js';
import { Buffer, unpackLater } from './platform.js';
import { fromBase64, leaves, plainBase64, textOf } from './unwrap.js';

export const PACKING = 'Packing';
const MOST_VALUES = 20000; // Of one page
const LONGEST_DIGESTED = 1 << 20;
const SOON = 3000; // Milliseconds between packing and sending.
const LATE = 1000; // The answer of a promise is written down after the code that was waiting for it has run.
const EMPTY = new Set(['undefined', 'null', 'true', 'false', 'object', 'function', '[object Object]']);

const letters = text => text.toLowerCase().replace(/[^a-z]/g, '');
const digits = text => /^-?\d+(\.\d+)?$/.test(text) && text.replace(/\D/g, '').length;
// Would two places hold this by accident?
export const isTelling = text => !EMPTY.has(text) && (digits(text) ? digits(text) >= 3 : text.length >= 5);
const sameName = (field, api) => {
  const [a, b] = [letters(field.split('.').at(-1)), letters(api.split('.').at(-1))];
  return a.length > 3 && (b.includes(a) || a.includes(b));
};

// The answer of a promise is written down late, but it carries the mark of its call: process, thread, and place on that thread.
const byCall = ({ mark: a }, { mark: b }) => (a && b && a[0] === b[0] && a[1] === b[1] ? a[2] - b[2] : 0);

const bytesOf = value => (typeof value === 'string' ? new TextEncoder().encode(value) : value);
// One spelling for text and bytes, so that what one call made can be found again in what the next one was given.
export function spelled(value) {
  if (typeof value !== 'string') return textOf(value) ?? plainBase64(Buffer.from(value).toString('base64'));
  // Scripts keep bytes in strings, one per character.
  if (/[\x80-\xff]/.test(value) && !/[^\0-\xff]/.test(value)) return plainBase64(Buffer.from(Uint8Array.from(value, c => c.charCodeAt(0))).toString('base64'));
  return value;
}

// What one page has read so far.
class Known {
  #values = new Map();
  #long = [];
  #digests = new Map();
  #undigested = [];
  #address;
  constructor(address) { this.#address = address; }

  add(item, raw) {
    if (raw.value === undefined || raw.value === '' || typeof raw.value === 'boolean' || raw.kind === 'boolean') return;
    const isText = typeof raw.value === 'string';
    const parts = raw.kind === 'json' ? leaves(raw.value) : [{ at: '', text: typeof raw.value === 'object' ? spelled(raw.value) : String(raw.value) }];
    for (const { at, text } of parts) {
      if (this.#values.size > MOST_VALUES) return;
      // The page's own address is in nearly every request, whoever read it.
      if (this.#address.includes(text) || (text.includes('%') && leaves(text).some(l => this.#address.includes(l.text)))) continue;
      const from = { id: item.id, at: item.at, name: item.name, part: at };
      const same = this.#values.get(text);
      if (same) {
        if (same.length < 20 && !same.some(s => s.name === from.name)) same.push(from);
        continue;
      }
      this.#values.set(text, [from]);
      if (text.length >= 12) this.#long.push(text);
    }
    if ((isText || typeof raw.value === 'object') && raw.value.length >= 5 && raw.value.length <= LONGEST_DIGESTED) this.#undigested.push({ bytes: bytesOf(raw.value), text: parts[0]?.text });
  }

  async find(fields, before) {
    const out = new Map();
    const hit = (text, field, how) => {
      for (const from of this.#values.get(text) ?? []) {
        if (from.at > before || (!how && !isTelling(text) && !sameName(field.at, from.part || from.name))) continue;
        const key = `${from.id} ${field.at}`;
        if (!out.has(key)) out.set(key, { from: from.id, name: from.name, field: field.at, how: how ?? 'as it is' });
      }
    };
    const all = fields.map(f => f.text).join('\n');
    const long = this.#long.filter(text => all.includes(text));
    for (const field of fields) {
      hit(field.text, field);
      if (!field.opened) for (const text of long) if (field.text.length > text.length && field.text.includes(text)) hit(text, field, 'inside a longer text');
      // "1920x1080x24"
      if (field.text.length < 60) for (const number of field.text.match(/\d{3,}/g) ?? []) if (number !== field.text && number.length < 7) hit(number, field, 'inside a longer text');
      if (looksLikeDigest(field.text)) {
        await this.#digest();
        const found = this.#digests.get(field.text.toLowerCase());
        if (found) hit(found.text, field, `as ${found.method}`);
      }
    }
    return [...out.values()];
  }
  async #digest() {
    for (const { bytes, text } of this.#undigested.splice(0)) {
      if (text !== undefined) for (const [method, digest] of await digests(bytes)) this.#digests.set(digest, { method, text });
    }
  }
}

export class Flows {
  #session;
  #known = new Map(); // By page
  #next = 0;
  #open = new Set(); // Requests that are not finished yet
  #hits = new Map(); // By the item the value went into
  #busy = Promise.resolve();
  constructor(session) { this.#session = session; }

  // Looks at everything new, one caller after the other.
  #catchUp() {
    this.#busy = this.#busy.then(async () => {
      const { items } = this.#session;
      for (; this.#next < items.length; this.#next++) {
        const item = items[this.#next];
        if (item.kind === 'take') this.#read(item);
        if (item.kind === 'send' ? !item.own : item.kind === 'store' || item.kind === 'message' || item.group === PACKING) this.#open.add(item);
      }
      for (const item of this.#open) {
        if (item.kind === 'send' && !item.done) continue;
        this.#open.delete(item);
        this.#hits.set(item.id, await this.#knownTo(item.page).find(await this.#fields(item), item.at + (item.took ?? 0)));
      }
    });
    return this.#busy;
  }
  #knownTo(page) {
    const known = this.#known.get(page) ?? new Known(this.#session.pages.get(page)?.url ?? '');
    this.#known.set(page, known);
    return known;
  }
  #read(item) {
    const raw = this.#session.raws.get(item.id);
    if (raw && item.how !== 'set' && !item.world) this.#knownTo(item.page).add(item, raw);
  }

  async #upload(item) {
    const bytes = this.#session.bodies.get(item.id)?.upload;
    if (!bytes?.length) return undefined;
    // Sites pack bodies with CompressionStream.
    return bytes[0] === 0x1f && bytes[1] === 0x8b ? await unpackLater('gzip', bytes) ?? bytes : bytes;
  }
  async #fields(item) {
    const out = [];
    const take = (where, value) => out.push(...leaves(value).map(f => ({ ...f, at: [where, f.at].filter(Boolean).join(' ') })));
    if (item.kind !== 'send') {
      const raw = this.#session.raws.get(item.id);
      if (raw?.value !== undefined) take('', typeof raw.value === 'object' ? spelled(raw.value) : raw.value);
      return out;
    }
    if (URL.canParse(item.url)) {
      const { pathname, searchParams } = new URL(item.url);
      take('address', Object.fromEntries(searchParams));
      for (const part of pathname.split('/')) if (part.length > 4) take('path', part);
    }
    const body = await this.#upload(item);
    if (body) take('body', textOf(body) ?? '');
    for (const m of this.#session.bodies.get(item.id)?.messages ?? []) if (m.sent) take('message', textOf(m.bytes) ?? '');
    return out;
  }

  // For a reading: everything it went into. For a request, cookie or message: the readings in it, and how it was packed.
  async of(id) {
    await this.#catchUp();
    const item = this.#session.items[id - 1];
    const into = [];
    if (item.kind === 'take') for (const [to, hits] of this.#hits) for (const h of hits) if (h.from === id && to !== id) into.push({ to, field: h.field, how: h.how });
    const holds = this.#hits.get(id) ?? [];
    return { into: into.slice(0, 100), holds: holds.filter(h => h.from !== id && this.#session.items[h.from - 1].group !== PACKING).slice(0, 200), ...(item.kind === 'send' && item.sent && { packed: await this.#packed(item) }) };
  }

  // What left the computer, by host.
  async left(page) {
    await this.#catchUp();
    const hosts = new Map();
    for (const [id, hits] of this.#hits) {
      const item = this.#session.items[id - 1];
      if (item.kind !== 'send' || (page && item.page !== page)) continue;
      const host = new URL(item.url, 'http://x').host;
      const row = hosts.get(host) ?? { host, names: new Set(), requests: new Set() };
      for (const h of hits) {
        if (this.#session.items[h.from - 1].group === PACKING) continue;
        row.names.add(h.name);
        row.requests.add(id);
      }
      if (row.names.size) hosts.set(host, row);
    }
    return [...hosts.values()].map(r => ({ host: r.host, names: [...r.names], requests: [...r.requests] })).sort((a, b) => b.names.length - a.names.length);
  }

  // From the request back to the call that first put the payload together, as far as each step was given what the one before it made.
  async #packed(item) {
    const upload = await this.#upload(item);
    if (!upload) return undefined;
    const wanted = new Set([spelled(upload), plainBase64(spelled(upload))]);
    for (const { text } of leaves(textOf(upload) ?? '')) {
      if (text.length < 16) continue;
      wanted.add(text).add(plainBase64(text));
      const bytes = /^[\w+/-]+={0,2}$/.test(text) && fromBase64(text);
      if (bytes) wanted.add(spelled(bytes));
    }
    const { items, raws } = this.#session;
    const steps = [];
    const near = [];
    const mine = new Set(item.stack.map(s => `${s.url} ${s.fn} ${s.range}`));
    // By time, not by place in the list: the network's record of a request can arrive before the page's own records.
    const calls = items.filter(i => i.group === PACKING && i.page === item.page && i.at <= item.at + (i.how === 'was answered' ? LATE : 0) && item.at - i.at < 60000).sort((a, b) => b.at - a.at || b.id - a.id);
    for (const call of calls) {
      if (steps.length === 12) break;
      const raw = raws.get(call.id);
      if (!raw) continue;
      const made = [raw.value, ...(call.name === 'TextEncoder.encodeInto' ? [raw.args?.[1]] : [])].filter(v => v?.length >= 16).map(spelled);
      if (made.some(m => wanted.has(m))) {
        steps.push({ id: call.id, name: call.name, who: call.who, mark: raw.mark });
        for (const given of raw.args ?? []) if (given?.length >= 16) wanted.add(spelled(given));
      } else if (item.at - call.at < SOON && call.stack.some(s => mine.has(`${s.url} ${s.fn} ${s.range}`))) near.unshift({ id: call.id, name: call.name, who: call.who });
    }
    if (steps.length) return { sure: true, steps: steps.reverse().sort(byCall) };
    if (near.length) return { sure: false, steps: near.slice(-6) };
    // The site has its own code for this. What kept the computer busy just before is where to look first.
    const busy = items.filter(i => i.kind === 'run' && i.page === item.page && Math.abs(item.at - i.at) < SOON).sort((a, b) => b.ms - a.ms)[0];
    return { sure: false, steps: [], ...(busy && { busy: { id: busy.id, who: busy.who, ms: busy.ms } }) };
  }
}
