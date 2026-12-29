// Where the things a site read end up: in a request, a cookie, a message or a WASM module, as they are, inside something longer, or as
// a digest.
// This compares values, it does not follow them through the code. The same value in both places is a strong hint, not a proof, so values
// that turn up everywhere, such as 8 or "true", only count when the field has the name of what was read.
import { digestIn, digests } from './digests.js';
import { fieldsOf, headFieldsOf, spelled, uploadOf } from './sent.js';
import { Beginnings, mayBeAddress, wasmFields } from './wasm-fields.js';
import { fromBase64, plainBase64 } from './byte-text.js';
import { leaves, readable, textOf } from './unwrap.js';

export const PACKING = 'Packing';
const BEGINNING = 'its beginning';
const MOST_VALUES = 20000; // Of one page
const LONGEST_DIGESTED = 1 << 20;
const SOON = 3000; // Milliseconds between packing and sending.
const LATE = 1000; // The answer of a promise is written down after the code that was waiting for it has run.
const EMPTY = new Set(['undefined', 'null', 'true', 'false', 'object', 'function', '[object Object]']);

const letters = text => text.toLowerCase().replace(/[^a-z]/g, '');
const digits = text => /^-?\d+(\.\d+)?$/.test(text) && text.replace(/\D/g, '').length;
// Would two places hold this by accident?
export const isTelling = text => !EMPTY.has(text) && (digits(text) ? digits(text) >= 3 : text.length >= 5);
// Too long to be the same by accident. A digest always is. Anything else is only probable, however well it fits.
// The beginning of a text is not the text: two pictures of one size begin alike.
export const isSure = (text, how) => how !== BEGINNING && (!!how?.startsWith('as ') || (digits(text) ? digits(text) >= 8 : text.length >= 12));
const sameName = (field, api) => {
  const [a, b] = [letters(field.split('.').at(-1)), letters(api.split('.').at(-1))];
  return a.length > 3 && (b.includes(a) || a.includes(b));
};

// The answer of a promise is written down late, but it carries the mark of its call: process, thread, and place on that thread.
const byCall = ({ mark: a }, { mark: b }) => (a && b && a[0] === b[0] && a[1] === b[1] ? a[2] - b[2] : 0);

const bytesOf = value => (typeof value === 'string' ? new TextEncoder().encode(value) : value);
// The single values in what was read. A flag says nothing about anybody.
function partsOf({ value, kind }) {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean' || kind === 'boolean') return [];
  if (kind === 'json') return leaves(value);
  return [{ at: '', text: typeof value === 'object' ? spelled(value) : String(value) }];
}

// What one page has read so far.
class Known {
  #values = new Map();
  #long = [];
  #beginnings = new Beginnings();
  #digests = new Map();
  #undigested = [];
  #address;
  full = false; // Later values were not kept.
  constructor(address) { this.#address = address; }

  add(item, raw) {
    const parts = partsOf(raw);
    if (!parts.length) return;
    const isText = typeof raw.value === 'string';
    for (const { at, text } of parts) {
      if (this.#values.size > MOST_VALUES) {
        this.full = true;
        return;
      }
      // The page's own address is in nearly every request, whoever read it.
      if (this.#address.includes(text) || (text.includes('%') && leaves(text).some(l => this.#address.includes(l.text)))) continue;
      const from = { id: item.id, at: item.at, name: item.name, part: at };
      const same = this.#values.get(text);
      if (same) {
        if (same.length < 20 && !same.some(s => s.name === from.name)) same.push(from);
        continue;
      }
      this.#values.set(text, [from]);
      if (text.length < 12) continue;
      this.#long.push(text);
      this.#beginnings.add(text);
    }
    if ((isText || typeof raw.value === 'object') && raw.value.length >= 5 && raw.value.length <= LONGEST_DIGESTED) this.#undigested.push({ bytes: bytesOf(raw.value), text: parts[0]?.text });
  }

  async find(fields, before) {
    const out = new Map();
    const hit = (text, field, how) => {
      for (const from of this.#values.get(text) ?? []) {
        if (from.at > (field.before ?? before) || (!how && !isTelling(text) && !sameName(field.at, from.part || from.name))) continue;
        const key = `${from.id} ${field.at}`;
        if (!out.has(key)) out.set(key, { from: from.id, name: from.name, field: field.at, how: how ?? 'as it is', sure: isSure(text, how) && !(field.number && mayBeAddress(text)), text, recorded: field.recorded });
      }
    };
    const all = fields.filter(f => !f.opened && !f.number && !f.memory).map(f => f.text).join('\n');
    const long = all ? this.#long.filter(text => all.includes(text)) : [];
    for (const field of fields) {
      // Of memory that was cut nobody knows that it is all there was, so it is never "as it is".
      if (!field.recorded) hit(field.text, field);
      if (field.number) continue;
      this.#inMemory(field, hit);
      if (!field.opened && !field.memory) for (const text of long) if (field.text.length > text.length && field.text.includes(text)) hit(text, field, 'inside a longer text');
      // "1920x1080x24"
      if (field.text.length < 60) for (const number of field.text.match(/\d{3,}/g) ?? []) if (number !== field.text && number.length < 7) hit(number, field, 'inside a longer text');
      const digest = digestIn(field.text);
      if (digest) {
        await this.#digest();
        const found = this.#digests.get(digest);
        if (found) hit(found.text, field, `as ${found.method}`);
      }
    }
    return [...out.values()];
  }
  #inMemory(field, hit) {
    if (!field.memory || field.opened) return;
    for (const { text, whole } of this.#beginnings.in(field)) {
      if (field.recorded || text !== field.text) hit(text, field, whole ? 'inside a longer text' : BEGINNING);
    }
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
        if (item.kind === 'wasm') await this.#search(item, wasmFields(item));
        if (item.kind === 'send' ? !item.own : item.kind === 'store' || item.kind === 'message' || item.group === PACKING) this.#open.add(item);
      }
      for (const item of this.#open) {
        if (item.kind === 'send' && !item.done) continue;
        this.#open.delete(item);
        // Headers are written when a request begins; a message on it can come later.
        const head = item.kind === 'send' ? (await headFieldsOf(item)).map(f => ({ ...f, before: item.at })) : [];
        await this.#search(item, [...await fieldsOf(this.#session, item), ...head]);
      }
    });
    return this.#busy;
  }
  async #search(item, fields) {
    if (item.kind === 'wasm' && !fields.length) return; // Only counted
    const hits = await this.#knownTo(item.page).find(fields, item.at + (item.took ?? 0));
    if (hits.length || item.kind !== 'wasm') this.#hits.set(item.id, hits);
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

  // The readings in a request, cookie or message, each with the `text` that was found.
  async readingsIn(id) {
    await this.#catchUp();
    return (this.#hits.get(id) ?? []).filter(h => h.from !== id && this.#session.items[h.from - 1].group !== PACKING);
  }
  // For a reading: everything it went into. For a request, cookie or message: the readings in it, and how it was packed.
  async of(id) {
    await this.#catchUp();
    const item = this.#session.items[id - 1];
    const into = item.kind === 'take' ? this.#into(item) : [];
    const holds = await this.readingsIn(id);
    return {
      into: into.slice(0, 100), holds: holds.slice(0, 200).map(({ text, ...h }) => h), total: { into: into.length, holds: holds.length },
      ...(this.#known.get(item.page)?.full && { full: true }), ...(item.kind === 'send' && item.sent && { packed: await this.#packed(item) }),
    };
  }
  // A value read several times is remembered once, so what counts is the name and the value, not which of the readings it was.
  #into(item) {
    const raw = this.#session.raws.get(item.id);
    const texts = new Set(raw && item.how !== 'set' ? partsOf(raw).map(p => p.text) : []);
    const into = [], calls = new Map();
    for (const [to, hits] of this.#hits) {
      const target = this.#session.items[to - 1];
      if (to === item.id || target.page !== item.page || target.at + (target.took ?? 0) < item.at) continue;
      for (const h of hits) {
        if (h.name !== item.name || !texts.has(h.text)) continue;
        const row = { to, field: h.field, how: h.how, sure: h.sure, ...(h.recorded && { recorded: h.recorded }) };
        // A module is called over and over with the same thing, and a cookie goes with every request to its site. One row for all of
        // it, or the rest would have no room.
        const key = target.kind === 'wasm' ? [target.module, target.name, h.field, h.how, h.recorded].join('|') : h.field.startsWith('cookie ') && [new URL(target.url, 'http://x').host, h.field, h.how].join('|');
        const same = calls.get(key);
        if (same) {
          same.calls++;
          continue;
        }
        if (key) calls.set(key, Object.assign(row, { calls: 1 }));
        into.push(row);
      }
    }
    return into;
  }

  // Where the values of each API went on a page: name -> [{ to: the item, field, how, sure }], one for each field.
  async ends(page) {
    await this.#catchUp();
    const out = new Map();
    for (const [to, hits] of this.#hits) {
      const target = this.#session.items[to - 1];
      if (page && target.page !== page) continue;
      for (const { from, name, field, how, sure } of hits) {
        if (from === to || this.#session.items[from - 1].group === PACKING) continue;
        if (!out.has(name)) out.set(name, []);
        out.get(name).push({ to, field, how, sure });
      }
    }
    return out;
  }

  // What left the computer, by host. With `lonely` only what no page is known for.
  async left(page, lonely = false) {
    await this.#catchUp();
    const hosts = new Map();
    for (const [id, hits] of this.#hits) {
      const item = this.#session.items[id - 1];
      if (item.kind !== 'send' || (page && item.page !== page) || (lonely && item.page)) continue;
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
    const upload = await uploadOf(this.#session, item);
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
    const plain = readable(textOf(upload) ?? '');
    if (plain && !plain.closed.length) return { sure: false, steps: [], plain };
    if (near.length) return { sure: false, steps: near.slice(-6), ...(plain && { plain }) };
    // The site has its own code for this. What kept the computer busy just before is where to look first.
    const busy = items.filter(i => i.kind === 'run' && i.page === item.page && Math.abs(item.at - i.at) < SOON).sort((a, b) => b.ms - a.ms)[0];
    return { sure: false, steps: [], ...(plain && { plain }), ...(busy && { busy: { id: busy.id, who: busy.who, ms: busy.ms } }) };
  }
}
