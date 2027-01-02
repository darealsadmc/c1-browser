// Where the things a site read end up: in a request, a cookie, a message or a WASM module, as they are, inside
// something longer, or as a digest. This compares values, it does not follow them through the code. The same value in
// both places is a strong hint, not a proof, so values that turn up everywhere, such as 8 or "true", only count when
// the field has the name of what was read.
import { digestIn, digests } from './digests.js';
import { lastName } from './field-way.js';
import { fieldsOf, fieldsOfAddress, fieldsOfMessages, headFieldsOf, spelled, uploadOf } from './sent.js';
import { Beginnings, mayBeAddress, wasmFields } from './wasm-fields.js';
import { packersOf } from './packers.js';
import { leaves, stateOf, textOf } from './unwrap.js';

export const PACKING = 'Packing';
const RANDOM = 'Crypto.getRandomValues';
// What the browser tells of itself. What it only kept for the page, such as a cookie, was made by somebody else.
const OWN_ANSWERS = new Set([
  'Canvas',
  'WebGL and GPU',
  'Audio',
  'Fonts',
  'Browser and device',
  'Screen and window',
  'Permissions and media',
]);
const SHOWN_FIELDS = 40; // Of one request, with the calls that made them
const BEGINNING = 'its beginning';
const NAME = 'name of a field'; // {"Arial": 1}
const MOST_VALUES = 20000; // Of one page
const LONGEST_DIGESTED = 1 << 20;
const SOON = 3000; // Milliseconds between packing and sending.
const LATE = 1000; // The answer of a promise is written down after the code that was waiting for it has run.
const AT_ONCE = 500; // Messages that wait before they are looked through without anybody asking
const MOST_WAITING = 64 << 20; // Bytes of them
const MOST_HITS = 5000; // Of one channel
const EMPTY = new Set(['undefined', 'null', 'true', 'false', 'object', 'function', '[object Object]']);

const letters = (text) => text.toLowerCase().replace(/[^a-z]/g, '');
const digits = (text) => /^-?\d+(\.\d+)?$/.test(text) && text.replace(/\D/g, '').length;
// Would two places hold this by accident?
export const isTelling = (text) => !EMPTY.has(text) && (digits(text) ? digits(text) >= 3 : text.length >= 5);
// Too long to be the same by accident. A digest always is. Anything else is only probable, however well it fits.
// The beginning of a text is not the text: two pictures of one size begin alike.
export const isSure = (text, how) =>
  how !== BEGINNING && (!!how?.startsWith('as ') || (digits(text) ? digits(text) >= 8 : text.length >= 12));
const sameName = (field, api) => {
  const [a, b] = [letters(lastName(field)), letters(api.split('.').at(-1))];
  return a.length > 3 && (b.includes(a) || a.includes(b));
};

// The answer of a promise is written down late, but it carries the mark of its call: process, thread, and place on that
// thread.
const byCall = ({ mark: a }, { mark: b }) => (a && b && a[0] === b[0] && a[1] === b[1] ? a[2] - b[2] : 0);

const bytesOf = (value) => (typeof value === 'string' ? new TextEncoder().encode(value) : value);
// The single values in what was read. A flag says nothing about anybody.
function partsOf({ value, kind }) {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean' || kind === 'boolean')
    return [];
  if (kind === 'json') return leaves(value);
  return [{ at: '', text: typeof value === 'object' ? spelled(value) : String(value) }];
}

// The texts in an object that a call was given, such as options. One that is not whole stays as it is.
function textsIn(json) {
  const texts = [];
  const add = (v) => (typeof v === 'string' ? texts.push(v) : v && typeof v === 'object' && Object.values(v).forEach(add)); // prettier-ignore
  try {
    add(JSON.parse(json));
    return texts;
  } catch {
    return [json];
  }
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
  missed = new Set(); // The APIs that gave them
  constructor(address) {
    this.#address = address;
  }

  add(item, raw) {
    const parts = partsOf(raw);
    if (!parts.length) return;
    const isText = typeof raw.value === 'string';
    for (const { at, text } of parts) {
      if (this.#values.size > MOST_VALUES) {
        this.full = true;
        this.missed.add(item.name);
        return;
      }
      // The page's own address is in nearly every request, whoever read it.
      if (
        this.#address.includes(text) ||
        (text.includes('%') && leaves(text).some((l) => this.#address.includes(l.text)))
      )
        continue;
      const from = { id: item.id, at: item.at, name: item.name, part: at };
      const same = this.#values.get(text);
      if (same) {
        if (same.some((s) => s.name === from.name)) continue;
        if (same.length < 20) same.push(from);
        else this.missed.add(item.name);
        continue;
      }
      this.#values.set(text, [from]);
      if (text.length < 12) continue;
      this.#long.push(text);
      this.#beginnings.add(text);
    }
    // A script digests a number as the text of it.
    const whole = typeof raw.value === 'number' ? String(raw.value) : raw.value;
    const isBytes = isText || typeof whole === 'string' || typeof whole === 'object';
    if (isBytes && whole.length >= 5 && whole.length <= LONGEST_DIGESTED)
      this.#undigested.push({ bytes: bytesOf(whole), text: parts[0]?.text });
  }

  // `names` are those of the fields: only a whole value counts there, and never one that turns up everywhere.
  async find(fields, before, names = []) {
    const out = new Map();
    const hit = (text, field, how) => {
      for (const from of this.#values.get(text) ?? []) {
        if (
          from.at > (field.before ?? before) ||
          (!how && !isTelling(text) && !sameName(field.at, from.part || from.name))
        )
          continue;
        const key = `${from.id} ${field.at}`;
        if (!out.has(key))
          out.set(key, {
            from: from.id,
            name: from.name,
            field: field.at,
            how: how ?? 'as it is',
            sure: isSure(text, how) && !(field.number && mayBeAddress(text)),
            text,
            recorded: field.recorded,
            ...(field.message && { message: field.message }),
          });
      }
    };
    const all = fields
      .filter((f) => !f.opened && !f.number && !f.memory)
      .map((f) => f.text)
      .join('\n');
    const long = all ? this.#long.filter((text) => all.includes(text)) : [];
    for (const field of fields) {
      // Of memory that was cut nobody knows that it is all there was, so it is never "as it is".
      if (!field.recorded) hit(field.text, field);
      if (field.number) continue;
      this.#inMemory(field, hit);
      if (!field.opened && !field.memory)
        for (const text of long)
          if (field.text.length > text.length && field.text.includes(text)) hit(text, field, 'inside a longer text');
      // "1920x1080x24"
      if (field.text.length < 60)
        for (const number of field.text.match(/\d{3,}/g) ?? [])
          if (number !== field.text && number.length < 7) hit(number, field, 'inside a longer text');
      const digest = digestIn(field.text);
      if (digest) {
        await this.#digest();
        const found = this.#digests.get(digest);
        if (found) hit(found.text, field, `as ${found.method}`);
      }
    }
    for (const name of names) if (isTelling(name.text)) hit(name.text, name, NAME);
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
      if (text !== undefined)
        for (const [method, digest] of await digests(bytes)) this.#digests.set(digest, { method, text });
    }
  }
}

// Its messages are looked through one after the other as they come, see message().
const isChannel = (item) => item.method === 'WebRTC';

export class Flows {
  #session;
  #known = new Map(); // By page
  #next = 0;
  #open = new Set(); // Requests that are not finished yet
  #cut = new Set(); // Items with more values than are compared, and the pages they are of
  #hits = new Map(); // By the item the value went into
  #busy = Promise.resolve();
  #messages = []; // Of data channels, not looked through yet: { item, m, at }
  #waiting = 0; // Bytes of them
  constructor(session) {
    this.#session = session;
  }

  // A message that was sent over a data channel. A page can send so many that the session does not keep them all, so
  // the readings in it are looked for soon and only those are kept.
  message(item, m, at) {
    this.#messages.push({ item, m, at });
    this.#waiting += m.bytes.length;
    while (this.#waiting > MOST_WAITING && this.#messages.length > 1) {
      const old = this.#messages.shift();
      this.#waiting -= old.m.bytes.length;
      old.item.unreadMessages = (old.item.unreadMessages ?? 0) + 1;
    }
    if (this.#messages.length === AT_ONCE) this.#catchUp();
  }
  async #lookThrough(item, list) {
    const all = Object.assign([], { names: [] });
    for (const { m, at } of list) {
      const fields = await fieldsOfMessages([m]);
      all.push(...fields.map((f) => ({ ...f, before: at, message: m.n })));
      all.names.push(...fields.names.map((name) => ({ ...name, before: at, message: m.n })));
      all.isCut ||= fields.isCut;
    }
    await this.#search(item, all);
  }

  // Looks at everything new, one caller after the other.
  #catchUp() {
    this.#busy = this.#busy.then(async () => {
      const { items } = this.#session;
      for (; this.#next < items.length; this.#next++) {
        const item = items[this.#next];
        if (item.kind === 'take') this.#read(item);
        if (item.kind === 'wasm') await this.#search(item, wasmFields(item));
        if (
          item.kind === 'send' ? !item.own : item.kind === 'store' || item.kind === 'message' || item.group === PACKING
        )
          this.#open.add(item);
      }
      const messages = this.#messages.splice(0);
      this.#waiting = 0;
      for (const [item, list] of Map.groupBy(messages, (m) => m.item)) await this.#lookThrough(item, list);
      for (const item of this.#open) {
        if (item.kind === 'send' && !item.done && !isChannel(item)) continue;
        this.#open.delete(item);
        if (isChannel(item)) {
          await this.#search(item, await fieldsOfAddress(item));
          continue;
        }
        // Headers are written when a request begins; a message on it can come later.
        const head = item.kind === 'send' ? (await headFieldsOf(item)).map((f) => ({ ...f, before: item.at })) : [];
        const fields = await fieldsOf(this.#session, item);
        await this.#search(item, Object.assign([...fields, ...head], { isCut: fields.isCut, names: fields.names }));
      }
    });
    return this.#busy;
  }
  async #search(item, fields) {
    if (item.kind === 'wasm' && !fields.length) return; // Only counted
    const hits = await this.#knownTo(item.page).find(fields, item.at + (item.took ?? 0), fields.names);
    if (hits.length || item.kind !== 'wasm')
      this.#hits.set(item.id, isChannel(item) ? this.#withEarlier(item, hits) : hits);
    if (fields.isCut) this.#cut.add(item.id).add(item.page);
  }
  // One reading in one field is told once, with the first message that had it.
  #withEarlier(item, hits) {
    const all = this.#hits.get(item.id) ?? [];
    const known = new Set(all.map((h) => `${h.from} ${h.field}`));
    const fresh = hits.filter((h) => !known.has(`${h.from} ${h.field}`));
    if (all.length + fresh.length > MOST_HITS) this.#cut.add(item.id).add(item.page);
    return [...all, ...fresh].slice(0, MOST_HITS);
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
    return (this.#hits.get(id) ?? []).filter((h) => h.from !== id && this.#session.items[h.from - 1].group !== PACKING);
  }
  // For a reading: everything it went into. For a request, cookie or message: the readings in it, and how it was
  // packed.
  async of(id) {
    await this.#catchUp();
    const item = this.#session.items[id - 1];
    const into = item.kind === 'take' ? this.#into(item) : [];
    const holds = await this.readingsIn(id);
    return {
      into: into.slice(0, 100),
      holds: holds.slice(0, 200).map(({ text, ...h }) => h),
      total: { into: into.length, holds: holds.length },
      ...(this.#known.get(item.page)?.full && { full: true }),
      ...(this.#cut.has(item.kind === 'take' ? item.page : id) && { cut: true }),
      ...(item.kind === 'send' && item.sent && { packed: await this.#packed(item) }),
    };
  }
  // A value read several times is remembered once, so what counts is the name and the value, not which of the readings
  // it was.
  #into(item) {
    const raw = this.#session.raws.get(item.id);
    const texts = new Set(raw && item.how !== 'set' ? partsOf(raw).map((p) => p.text) : []);
    const into = [],
      calls = new Map();
    for (const [to, hits] of this.#hits) {
      const target = this.#session.items[to - 1];
      if (to === item.id || target.page !== item.page || target.at + (target.took ?? 0) < item.at) continue;
      for (const h of hits) {
        if (h.name !== item.name || !texts.has(h.text)) continue;
        const row = { to, field: h.field, how: h.how, sure: h.sure, ...(h.recorded && { recorded: h.recorded }) };
        // A module is called over and over with the same thing, and a cookie goes with every request to its site. One
        // row for all of it, or the rest would have no room.
        const key =
          target.kind === 'wasm'
            ? [target.module, target.name, h.field, h.how, h.recorded].join('|')
            : h.field.startsWith('cookie ') && [new URL(target.url, 'http://x').host, h.field, h.how].join('|');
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
  // `missed` has the APIs of which some values were not compared, `isCut`: something sent held more than is looked at.
  async ends(page) {
    await this.#catchUp();
    const mine = [...this.#known].filter(([id]) => !page || id === page);
    const out = Object.assign(new Map(), {
      missed: new Set(mine.flatMap(([, known]) => [...known.missed])),
      isCut: mine.some(([id]) => this.#cut.has(id)),
    });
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
    return [...hosts.values()]
      .map((r) => ({ host: r.host, names: [...r.names], requests: [...r.requests] }))
      .sort((a, b) => b.names.length - a.names.length);
  }

  // From the request back to the calls that put its fields together, see packers.js. `steps` are those of the largest
  // packed field and of the body as a whole, in the order in which they ran.
  async #packed(item) {
    const upload = await uploadOf(this.#session, item);
    if (!upload) return undefined;
    const { items, raws } = this.#session;
    const isBefore = (i) =>
      i.page === item.page && i.at <= item.at + (i.how === 'was answered' ? LATE : 0) && item.at - i.at < 60000;
    // By time, not by place in the list: the network's record of a request can arrive before the page's own records.
    const before = items
      .filter((i) => (i.group === PACKING || i.name === RANDOM) && raws.has(i.id) && isBefore(i))
      .sort((a, b) => b.at - a.at || b.id - a.id);
    const calls = before
      .filter((i) => i.group === PACKING)
      .map(({ id, name, how }) => {
        const { value, args = [], kinds = [] } = raws.get(id);
        return {
          id,
          name,
          isLate: how === 'was answered',
          made: [value, ...(name === 'TextEncoder.encodeInto' ? [args[1]] : [])],
          given: args.flatMap((arg, n) => (kinds[n] === 'json' ? textsIn(arg) : [arg])),
        };
      });
    const chances = before.filter((i) => i.name === RANDOM).map(({ id }) => ({ id, value: raws.get(id).value }));
    const isReading = (i) =>
      i.kind === 'take' &&
      OWN_ANSWERS.has(i.group) &&
      i.how !== 'set' &&
      !i.world &&
      i.page === item.page &&
      i.at <= item.at + (i.how === 'was answered' ? LATE : 0);
    const readings = items
      .filter(isReading)
      .map(({ id, name }) => ({ id, name, value: raws.get(id)?.value }))
      .filter((r) => typeof r.value === 'string' || ArrayBuffer.isView(r.value))
      .reverse();
    const { fields, main, left } = packersOf(upload, calls, chances, readings);
    const known = stateOf(textOf(upload), upload);
    // A field that no word explains is no riddle when every byte of it is known to have been made by calls seen here.
    const isKnown = ({ at, isName }) =>
      fields.some((f) => f.sure && ((!isName && f.at === at) || (f.at === '' && f.isPacked)));
    const why = known.why.filter((w) => !isKnown(w));
    const undecided = known.undecided.filter((w) => !isKnown(w));
    const isPacked =
      known.packed.length > 0 || known.why.length + known.undecided.length > why.length + undecided.length;
    const state = why.length ? 'unknown' : isPacked ? 'packed' : undecided.length ? 'undecided' : 'readable';
    const sorted = (steps) => {
      const own = [...new Map(steps.map((s) => [s.id, s])).values()];
      return own
        .map((s) => ({ id: s.id, name: s.name, who: items[s.id - 1].who, mark: raws.get(s.id).mark }))
        .sort((a, b) => byCall(a, b) || items[a.id - 1].at - items[b.id - 1].at || a.id - b.id);
    };
    const plain = known.as === 'JSON' || known.as === 'form' ? { as: known.as, closed: known.closed } : undefined;
    const hidden = left + Math.max(0, fields.length - SHOWN_FIELDS);
    const said = {
      state,
      ...(why.length && { why }),
      ...(undecided.length && { undecided }),
      ...(state === 'undecided' && known.isAllUndecided && { isAllUndecided: true }),
      ...(known.packed.length && { opened: known.packed }),
      ...(hidden && { left: hidden }),
      ...(plain && { plain }),
      ...(fields.length && {
        fields: fields.slice(0, SHOWN_FIELDS).map((f) => ({ ...f, steps: sorted(f.steps).map((s) => s.id) })),
      }),
    };
    const steps = sorted([...(main?.steps ?? []), ...(fields.find((f) => f.at === '')?.steps ?? [])]);
    if (steps.length) return { sure: main.sure && fields.every((f) => f.sure || !f.isPacked) && !left, steps, ...said };
    if (state === 'readable') return { sure: false, steps: [], ...said };
    const mine = new Set(item.stack.map((s) => `${s.url} ${s.fn} ${s.range}`));
    const used = new Set(fields.flatMap((f) => f.steps.map((s) => s.id)));
    const near = before.filter(
      (i) =>
        i.group === PACKING &&
        !used.has(i.id) &&
        item.at - i.at < SOON &&
        i.stack.some((s) => mine.has(`${s.url} ${s.fn} ${s.range}`)),
    );
    if (near.length)
      return {
        sure: false,
        steps: near
          .slice(0, 6)
          .reverse()
          .map(({ id, name, who }) => ({ id, name, who })),
        isNear: true,
        ...said,
      };
    // The site has its own code for this. What kept the computer busy just before is where to look first.
    const busy = items
      .filter((i) => i.kind === 'run' && i.page === item.page && Math.abs(item.at - i.at) < SOON)
      .sort((a, b) => b.ms - a.ms)[0];
    return { sure: false, steps: [], ...said, ...(busy && { busy: { id: busy.id, who: busy.who, ms: busy.ms } }) };
  }
}
