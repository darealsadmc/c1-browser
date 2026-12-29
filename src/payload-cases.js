// Finds the same payload in every recording: what a page sent to one address, or got from there, or one field of it.
import { gunzipSync } from 'node:zlib';
import { covers, siteInside } from './sites.js';
import { namedAs, numbered } from './field-way.js';
import { uploadOf } from './sent.js';
import { placesOfFields } from './text-fields.js';
import { textOf } from './unwrap.js';

export const PARTS = ['body', 'address', 'answer'];

const placeOf = (url) => {
  const { host, pathname } = URL.parse(url) ?? {};
  return host ? `${host}${pathname}` : '';
};
const patternOf = (like) => new RegExp(`^${like.split('*').map(RegExp.escape).join('.*')}$`);

/** What belongs to a target { like, method, part, field }, asked with an address and a method. */
export function matcher({ like, method }) {
  const pattern = patternOf(like);
  return (url, how) => how === method && pattern.test(placeOf(url));
}
export const targetOf = (item, { part, field, like }) => ({
  like: like ?? placeOf(item.url),
  method: item.method ?? 'GET',
  part: part ?? (item.sent ? 'body' : 'address'),
  ...(field !== undefined && { field }),
});

const opened = (text, isAddress) => {
  try {
    // A text in JSON is written with backslashes, and one in a form or address with percent signs.
    return isAddress ? decodeURIComponent(text) : JSON.parse(`"${text}"`);
  } catch {
    return text;
  }
};

/** The payload in the bytes or the address of one request: { input } or { missing: words }. */
export function payloadIn({ url, bytes }, { part, field }) {
  if (part !== 'address' && !bytes?.length) return { missing: 'nothing was recorded there' };
  const whole = part === 'address' ? url : textOf(bytes);
  if (field === undefined) return { input: whole ?? { '\0bytes': Buffer.from(bytes).toString('latin1') } };
  if (whole === undefined) return { missing: 'it is bytes, which have no fields' };
  const places = placesOfFields(whole);
  const found = namedAs(places, field);
  const isRepeated = !found.length && places.some((p) => p.name === numbered(field, 0));
  if (isRepeated)
    return { missing: 'it was sent more than once, each value with a number', has: places.map((p) => p.name) };
  if (!found.length) return { missing: 'it has no such field', has: places.map((p) => p.name) };
  const [{ from, to }] = found;
  const text = whole.slice(from, to);
  return { input: opened(text, !/^\s*[[{]/.test(whole)) };
}

/** Payloads of an opened recording: [{ recording, event, input | missing }]. */
export async function casesOfSession({ name, session, eventOf }, target) {
  const isOne = matcher(target);
  const items = session.items.filter((i) => i.kind === 'send' && !i.veiled && isOne(i.url ?? '', i.method ?? 'GET'));
  const cases = items.map(async (item) => {
    const kept = session.bodies.get(item.id);
    const bytes = target.part === 'answer' ? kept?.body : await uploadOf(session, item);
    return { recording: name, event: eventOf(item), ...payloadIn({ url: item.url, bytes }, target) };
  });
  return Promise.all(cases);
}

const plain = (bytes) => {
  if (bytes?.[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  try {
    return gunzipSync(bytes);
  } catch {
    return bytes;
  }
};

/** The same from a saved session, without opening its recording. `hidden` are sites an agent may not know about. */
export function casesOfStore(store, id, target, hidden) {
  const isOne = matcher(target);
  const isHidden = (url) => covers(hidden, siteInside(url));
  if (isHidden(store.instance(id).url)) return [];
  const column = target.part === 'answer' ? 'resp_body' : 'req_body';
  const rows = store.all(`SELECT id, url, method, ${column} body FROM requests WHERE instance=? ORDER BY id`, id);
  const mine = rows.filter((r) => isOne(r.url, r.method) && !isHidden(r.url));
  if (!mine.length) return [];
  const sql = "SELECT id, json_extract(data, '$.request') request FROM events WHERE instance=?";
  const events = new Map(store.all(sql, id).map((e) => [e.request, e.id]));
  return mine.map((r) => {
    const bytes = r.body ? plain(store.get(r.body)) : undefined;
    const where = { recording: String(id), request: r.id, event: events.get(r.id) };
    return { ...where, ...payloadIn({ url: r.url, bytes }, target) };
  });
}
