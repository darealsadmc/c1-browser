// One field out of the inside of every request, to tell requests with the same address apart:
//   query:id   header:x-kind   cookie:sid   sent:$.event.type   got:$.ok   got-header:server
// What wraps a value is opened as everywhere else: sent:"d (base64).ua" is the name src/sent.js gives it.
import { md5 } from './digests.js';
import { isInside, step, wayAsSent, wayTo } from './field-way.js';
import { readPath } from './json-text.js';
import { Buffer, unpackLater } from './platform.js';
import { fieldsOf, headFieldsOf } from './sent.js';
import { leavesLater, textOf } from './unwrap.js';

const LARGEST = 4_000_000; // Bytes of a body that is opened for one field
const LONGEST = 300; // Letters of a value
export const PARTS = {
  query: 'Parameter of the address',
  header: 'Header of the request',
  cookie: 'Cookie of the request',
  sent: 'Field of the body that was sent',
  got: 'Field of the answer',
  'got-header': 'Header of the answer',
};

/** { part, name } of `sent:$.event.type`, or undefined for what is no field. */
export function readField(text) {
  const [, part, name] = /^([a-z-]+):\s*(.+)$/s.exec(text.trim()) ?? [];
  return part && Object.hasOwn(PARTS, part) ? { part, name: name.trim() } : undefined;
}
export const sayField = ({ part, name }) => `${part}:${name}`;

// Several of one name one after the other, as for parameters.
const joined = (values) => (values.length ? values.join(', ') : undefined);
const headerValue = (list = [], name) =>
  joined(list.filter(([key]) => key.toLowerCase() === name.toLowerCase()).map(([, value]) => value));

/** A value as a column shows it. A long one is cut, with what tells it from another that begins alike. */
export function shownValue(value) {
  if (value.length <= LONGEST) return value;
  return `${value.slice(0, LONGEST)}… (${value.length} letters, md5 ${md5(Buffer.from(value))})`;
}

// A path as src/unwrap.js writes the way to a value: `$.a[0].b` is a.0.b.
const wayOf = (name) => (/^\$|^[^() ]*$/.test(name) ? ((readPath(name) && wayTo(readPath(name))) ?? name) : name);

// Whether a value was sent under this name: "body v" for v[0] and v[1], when v came twice.
const wasSentAs = ({ at, name: own }, name) =>
  own !== undefined && name === wayAsSent(at, own);

// The value of one name among { at, name, text }. With members, all of them one after the other.
function pick(fields, name) {
  const exact = fields.filter((f) => (f.at === name || wasSentAs(f, name)) && !f.opened);
  if (exact.length) return exact.map((f) => f.text).join(', ');
  const all = [...fields, ...(fields.empty ?? [])];
  const inside = all.filter((f) => isInside(f.at, name));
  if (!inside.length) return all.find((f) => f.at === name)?.text;
  const members = inside.map((f) => [f.at.slice(name.length).replace(/^[.\s]+/, ''), f.text]);
  if (members.every(([key]) => /^\d+$/.test(key))) members.sort(([x], [y]) => x - y); // Empty ones came last
  if (members.every(([key], n) => key === String(n))) return `[${members.map(([, text]) => text).join(', ')}]`;
  return `{${members.map(([key, text]) => `${key}: ${text}`).join(', ')}}`;
}

async function answerOf(session, id) {
  const kept = session.bodies.get(id);
  if (!kept?.body?.length || kept.body.length > LARGEST) return [];
  const bytes = kept.packed ? await unpackLater(kept.packed, kept.body) : kept.body;
  const text = bytes && bytes.length <= LARGEST && textOf(bytes);
  return text ? leavesLater(text) : [];
}

async function read(session, item, { part, name }) {
  if (part === 'query') return joined(URL.parse(item.url)?.searchParams.getAll(name) ?? []);
  if (part === 'header') return headerValue(item.sentHeaders, name);
  if (part === 'got-header') return headerValue(item.headers, name);
  if (part === 'cookie') return pick(await headFieldsOf(item), `cookie ${name}`);
  if (part === 'got') return pick(await answerOf(session, item.id), wayOf(name));
  if ((session.bodies.get(item.id)?.upload?.length ?? 0) > LARGEST) return undefined;
  const fields = await fieldsOf(session, item);
  // Brackets and points can belong to the name itself, as in a form with user[name] or user.name.
  return [name, wayOf(name), step(name)].reduce((found, way) => found ?? pick(fields, `body ${way}`), undefined);
}

/** The values of one field, remembered for requests that are over. */
export class RequestFields {
  #session;
  #known = new Map(); // Field as text -> Map of request -> value
  constructor(session) {
    this.#session = session;
  }
  /** [[id, value]] of the requests that have it. */
  async values(items, field) {
    const name = sayField(field);
    if (!this.#known.has(name)) this.#known.set(name, new Map());
    const known = this.#known.get(name);
    const out = [];
    for (const item of items) {
      if (item.kind !== 'send') continue;
      let value = known.get(item.id);
      if (!known.has(item.id)) {
        value = await read(this.#session, item, field);
        if (value !== undefined) value = shownValue(String(value));
        if (item.took !== undefined || item.error) known.set(item.id, value);
      }
      if (value !== undefined) out.push([item.id, value]);
    }
    return out;
  }
}
