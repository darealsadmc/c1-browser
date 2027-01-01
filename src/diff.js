import { createHash } from 'node:crypto';
import { digitsOf, exactJson } from './exact-json.js';
import { answerOf } from './names.js';
import { formFields, isForm } from './unwrap.js';

// Turns a label or "1,2,3" into captures. Watched sessions often share a label with captures of the same site but have
// no requests to compare.
export function pick(store, s) {
  if (s === undefined) return [];
  const isLive = (i) => !!JSON.parse(i.config ?? '{}').live,
    byId = /^\d+(,\d+)*$/.test(s);
  const found = byId
    ? s.split(',').map((n) => store.instance(Number(n)))
    : store.all('SELECT * FROM instances WHERE label=? AND ended IS NOT NULL', s).filter((i) => !isLive(i));
  const live = found.find(isLive);
  if (live) throw new Error(`Instance ${live.id} is a watched session, which diff cannot compare; use capture`);
  if (!found.length) throw new Error(`No captures labelled "${s}"`);
  return found.map((i) => i.id);
}

const isText = (b) => !b.includes(0) && Buffer.from(b.toString('utf8')).equals(b);
const summary = (b) => `<${b.length} bytes sha256:${createHash('sha256').update(b).digest('hex').slice(0, 16)}>`;

const ABSENT = '<absent>';
// What was sent besides the values: the order of names, and the bytes. Told only where it differs.
const ORDER = Symbol('order'),
  BYTES = Symbol('bytes'),
  HEADERS = Symbol('headers'),
  LOST = Symbol('lost');
const REQUESTS = Symbol('requests');
const LONG = 200; // Letters of an address without a host that are shown

// `a.b` as one name must not look like b in a, and "1" in JSON is not 1.
const below = (at, name) => (/[.(]/.test(name) ? `${at}[${JSON.stringify(name)}]` : `${at}.${name}`);
const isAmbiguous = (v) => v === ABSENT || /^(-?\d[\d.eE+-]*|true|false|null)$/.test(v);
function put(out, at, text) {
  let name = at;
  for (let n = 2; Object.hasOwn(out, name); n++) name = `${at} (${n})`;
  out[name] = text;
}

// Flattens a value to path -> string, looking inside JSON strings and base64-wrapped JSON.
function flatten(v, at, out, depth = 0) {
  if (typeof v === 'string' && depth < 8) {
    let inner;
    if (/^\s*[[{]/.test(v))
      try {
        inner = exactJson(v);
      } catch {}
    if (inner) return flatten(inner, `${at}(json)`, out, depth + 1);
    if (v.length > 7 && /^[\w+/-]+=*$/.test(v)) {
      const d = Buffer.from(v, 'base64').toString();
      if (/^\s*[[{]/.test(d))
        try {
          return flatten(exactJson(d), `${at}(b64)`, out, depth + 1);
        } catch {}
    }
  }
  if (v && typeof v === 'object' && digitsOf(v) === undefined && Object.keys(v).length) {
    if (!Array.isArray(v)) out[ORDER][at] = Object.keys(v);
    for (const [k, x] of Object.entries(v)) flatten(x, below(at, k), out, depth + 1);
  } else put(out, at, typeof v === 'string' && !(depth ? isAmbiguous(v) : v === ABSENT) ? v : JSON.stringify(v));
}

// Beside the fields: { order: place -> names in their order, bytes: place -> what identifies the text, lost: places of
// bodies that were sent and not recorded, requests: all of them as they were sent, see request-moves.js }.
export const shapeOf = (f) => ({ order: f[ORDER], bytes: f[BYTES], lost: f[LOST], requests: f[REQUESTS] });

// The part of an address that names the request, and what is left of it. Not every address has a host.
function addressOf({ method, url }) {
  const u = URL.parse(url);
  if (/^(https?|wss?):$/.test(u?.protocol)) return { base: `${method} ${u.origin}${u.pathname}`, search: u.search };
  const scheme = /^[a-z][\w+.-]*:/i.exec(url)?.[0] ?? '';
  // The rest of a blob: address is a random number.
  const rest = scheme === 'blob:' ? `${u?.origin}` : url.slice(scheme.length);
  return {
    base: `${method} ${scheme || 'no address'}`,
    search: '',
    rest: rest.length > LONG ? summary(Buffer.from(rest)) : rest,
  };
}

// A body that the page sent and that is not there. A gap does not say of which request it is, so where there is one,
// every request counts that could have had a body and does not say that it had none.
function lostBodies(store, instance) {
  const hasGap = store.all("SELECT 1 FROM gaps WHERE instance=? AND what='request-body' LIMIT 1", instance).length > 0;
  const without = store.all(
    "SELECT id, method, req_headers FROM requests WHERE instance=? AND type<>'Preflight' AND req_body IS NULL",
    instance,
  );
  const isLost = ({ method, req_headers: headers }) => {
    const size = Object.entries(JSON.parse(headers ?? '{}')).find(([name]) => /^content-length$/i.test(name))?.[1];
    return size === undefined ? hasGap && !/^(GET|HEAD|OPTIONS)$/.test(method) : Number(size) > 0;
  };
  return new Set(without.filter(isLost).map((r) => r.id));
}

export function fields(store, instance) {
  const out = { [ORDER]: {}, [BYTES]: {}, [HEADERS]: {}, [LOST]: new Set(), [REQUESTS]: [] },
    count = {};
  const lost = lostBodies(store, instance);
  for (const r of store.all("SELECT * FROM requests WHERE instance=? AND type<>'Preflight' ORDER BY id", instance)) {
    const { base, search, rest } = addressOf(r);
    const n = (count[base] = (count[base] ?? 0) + 1),
      key = `${base}#${n}`;
    out[REQUESTS].push({ at: key, target: r.target, isScript: JSON.parse(r.initiator ?? '{}').type === 'script' });
    out[`${key} status`] = answerOf(r).told || 'no answer';
    if (rest !== undefined) out[`${key} address`] = rest;
    else out[BYTES][`${key} query`] = summary(Buffer.from(search));
    for (const [k, v] of Object.entries(formFields(search.slice(1)))) flatten(v, `${key} query.${k}`, out);
    const headers = JSON.parse(r.req_headers ?? '{}');
    out[HEADERS][`${key} headers`] = Object.keys(headers);
    for (const [k, v] of Object.entries(headers)) out[`${key} header.${k.toLowerCase()}`] = String(v);
    if (lost.has(r.id)) out[LOST].add(`${key} body`);
    if (!r.req_body) continue;
    flattenBody(out, `${key} body`, store.get(r.req_body));
  }
  for (const { at, body, kind } of messages(store, instance)) {
    flattenBody(out, at, body);
    // A server is told whether a message is a text or bytes, also where the letters are the same.
    if (kind && out[BYTES][at]) out[BYTES][at] = `${kind} ${out[BYTES][at]}`;
  }
  return out;
}
function flattenBody(out, at, body) {
  if (!isText(body)) {
    out[at] = summary(body);
    return;
  }
  out[BYTES][at] = summary(body);
  const s = body.toString();
  if (isForm(s)) for (const [k, v] of Object.entries(formFields(s))) flatten(v, `${at}.${k}`, out);
  else flatten(s, at, out);
}

const KIND = { 1: 'text', 2: 'bytes' }; // By the opcode of a message
const CONTROL = '(8,9,10)'; // Close, ping and pong, which no page sends
// How the two computers of WebRTC found each other. The page does not send it, or sends it itself as something else.
const isSetup = (url, body) =>
  url === 'webrtc:connection' && /^(v=0|candidate:|$)/.test(body.subarray(0, 10).toString());
// What the page sent through WebSockets, WebTransport and data channels, each message with its place in its connection.
function messages(store, instance) {
  const count = {},
    out = [];
  for (const f of store.all(
    `SELECT * FROM frames WHERE instance=? AND direction='sent' AND opcode NOT IN ${CONTROL} ORDER BY id`,
    instance,
  )) {
    const url = f.url ?? '',
      body = store.get(f.body);
    if (isSetup(url, body)) continue;
    const base = connection(url);
    count[base] = (count[base] ?? 0) + 1;
    out.push({ at: `${base} message#${count[base]} data`, body, kind: KIND[f.opcode] });
  }
  return out;
}
function connection(url) {
  if (url.startsWith('webrtc:')) return `WebRTC webrtc:${encodeURIComponent(url.slice('webrtc:'.length))}`;
  if (!url) return 'WebSocket (unknown)'; // Opened before the recording began
  const { protocol, host, pathname } = new URL(url);
  return `${/^wss?:$/.test(protocol) ? 'WebSocket' : 'WebTransport'} ${protocol}//${host}${pathname}`;
}
const MESSAGE = /^(Web(?:Socket|Transport|RTC) \S+) message#\d+(?= data)/;
/** { connection, message } of a field that came from messages(), otherwise undefined. */
export function messageOf(field) {
  const [message, at] = MESSAGE.exec(field) ?? [];
  return message && { connection: at, message };
}

/** `POST https://a.example/x#1 body` of a field inside of it, or undefined for one of another place. */
export const bodyOf = (field) => /^\S+ \S+#\d+ body(?=$|[.( [])/.exec(field)?.[0];
const isUnknown = (run, field) => run[LOST].size > 0 && run[LOST].has(bodyOf(field));

/** What `diff` does not look at in these runs. */
export function notCompared(store, ids) {
  const lost = ids.reduce((n, i) => n + lostBodies(store, i).size, 0);
  const isOrdered = ids.every((i) => JSON.parse(store.instance(i)?.config ?? '{}').recorded);
  const addresses = (i) =>
    store
      .all("SELECT method, url FROM requests WHERE instance=? AND type<>'Preflight'", i)
      .map((r) => addressOf(r).base);
  const isOrderLeft = ids.some((i) => new Set(addresses(i)).size > 1);
  const hasReceived = ids.some(
    (i) => store.all("SELECT 1 FROM frames WHERE instance=? AND direction='received' LIMIT 1", i).length,
  );
  return [
    ...(isOrdered ? [] : ['the order of headers, which was not recorded']),
    ...(lost ? [`the body of ${lost === 1 ? '1 request' : `${lost} requests`}, which was not recorded`] : []),
    ...(isOrderLeft ? ['the order of requests to different addresses'] : []),
    ...(hasReceived ? ['the messages of sockets that the page received'] : []),
  ];
}

// constant: same everywhere. machine: stable within each group, differs between them. signal: changes from run to run.
export function diff(store, a, b = []) {
  const groups = [a, b].filter((g) => g.length).map((g) => g.map((i) => fields(store, i)));
  const keys = [...new Set(groups.flat().flatMap(Object.keys))].sort();
  // One run in a group gives no noise floor, so a difference there cannot be attributed.
  const floor = groups.every((g) => g.length > 1);
  const told = (field, of) => {
    // A run whose body is not there says nothing about what is in it.
    const known = groups.map((g) => g.filter((run) => !isUnknown(run, field)));
    const values = known.map((g) => [...new Set(g.map(of))]);
    const all = new Set(values.flat());
    const hasFloor = floor && known.every((g) => g.length > 1);
    const kind = values.some((v) => !v.length)
      ? 'unknown'
      : all.size === 1
        ? 'constant'
        : values.some((v) => v.length > 1)
          ? 'signal'
          : hasFloor
            ? 'machine'
            : 'unknown';
    return { field, kind, values };
  };
  const list = keys.map((field) => told(field, (f) => f[field] ?? ABSENT));
  const every = (what) => [...new Set(groups.flat().flatMap((f) => Object.keys(f[what])))].sort();
  const isOther = (f) => f.kind !== 'constant';
  // Only our own recorder keeps the order in which headers were sent; the debugging protocol sorts them.
  const isOrdered = [...a, ...b].every((i) => JSON.parse(store.instance(i)?.config ?? '{}').recorded);
  for (const at of every(HEADERS)) {
    const lists = groups.flat().map((f) =>
      f[HEADERS][at]
        ?.map((name) => name.toLowerCase())
        .toSorted()
        .join('\n'),
    );
    if (new Set(lists).size > 1) continue; // One that came or went is told above
    const sent = (f) =>
      isOrdered ? f[HEADERS][at] : f[HEADERS][at].toSorted((x, y) => (x.toLowerCase() < y.toLowerCase() ? -1 : 1));
    list.push(
      ...[told(`${at} (${isOrdered ? 'order and case' : 'case'} of names)`, (f) => sent(f).join(', '))].filter(isOther),
    );
  }
  // Names that came or went are told above, so only the same names in another order count here.
  for (const at of every(ORDER)) {
    const orders = groups
      .flat()
      .filter((f) => !isUnknown(f, at))
      .map((f) => f[ORDER][at]);
    if (orders.includes(undefined) || new Set(orders.map((o) => JSON.stringify(o.toSorted()))).size > 1) continue;
    list.push(...[told(`${at} (order of names)`, (f) => f[ORDER][at].join(', '))].filter(isOther));
  }
  for (const at of every(BYTES)) {
    if (list.some((f) => isOther(f) && f.field.startsWith(at))) continue;
    list.push(...[told(`${at} (bytes)`, (f) => f[BYTES][at] ?? ABSENT)].filter(isOther));
  }
  return list;
}
