// The questions about saved sessions, answered from a recording that is not saved: the open browser, or a file. The
// words are those of overview.js; only where the answers come from differs.
import { askedBy } from './asked-by.js';
import { blindSpots, couldHide } from './blind-spots.js';
import { callersOf } from './callers.js';
import { separate } from './comments.js';
import { unsearched } from './find.js';
import { gapsOf, heading, limited, pageNumber } from './follow.js';
import { by, eventsOf, inPart, offsetOf, overviewOf, sensorsOf, sourceAt, valueOf, whyOf } from './overview.js';
import { unpackLater } from './platform.js';
import { SECRET_HEADER } from './secret-headers.js';
import { fromPage } from './untrusted.js';
import { differentValues } from './whole-values.js';

const NEXT =
  'events(recording, kind, text) lists single events; why, value and source explain one; request and body show what was sent and received; scripts lists all code; follow, find and ask go across events; blind_spots names what it cannot tell.';

// The same shape as a saved session.
function bookOf(opened) {
  const { items } = opened.session;
  return {
    about: heading(opened),
    pages: opened.pages,
    started: opened.started,
    isLive: !!opened.live,
    items: items.filter((i) => !i.own).map((i) => ({ ...i, event: opened.eventOf(i) })),
    scripts: Object.fromEntries(
      [...Map.groupBy(shownScripts(opened), (s) => s.kind)].map(([kind, list]) => [kind, list.length]),
    ),
    gaps: gapsOf(opened),
  };
}

export function overview(opened) {
  const { next: _, ...all } = overviewOf(bookOf(opened));
  const spots = blindSpots(opened.session).map(({ apis: _apis, functions: _functions, ...spot }) => spot);
  return { ...all, ...(spots.length && { cannot_tell: spots }), next: NEXT };
}
const pageId = (opened, page) => (page === undefined ? {} : { page: opened.pages[page - 1]?.id });
/** An answer without events, with what of the recording could hide them. */
export function sayBlind(answer, opened, { kind, text, page }) {
  const hides = answer.total ? [] : couldHide(opened.session, { kind, text, ...pageId(opened, page) });
  return hides.length ? { ...answer, could_hide: hides } : answer;
}
export const events = (opened, o) => sayBlind(eventsOf(bookOf(opened), o), opened, o);
/** Everything that this recording cannot tell, of all pages or of one. */
export function blind(opened, { page } = {}) {
  if (page !== undefined && !opened.pages[page - 1]) throw new Error(`There is no page ${page}`);
  const not = unsearched(opened);
  return {
    ...heading(opened),
    ...(page !== undefined && { page }),
    cannot_tell: blindSpots(opened.session, pageId(opened, page)),
    ...(not.length && { not_searched: not }),
    gaps: gapsOf(opened),
  };
}
export const sensors = (opened) => sensorsOf(bookOf(opened), (reads) => differentValues(opened.session, reads));
// What the recorder could not see about a request may stand in the files it came from.
async function told(opened, item, event) {
  return { ...item, event, why: (await askedBy(opened.session, item)) ?? item.why };
}
export async function why(opened, { event }, secret) {
  return whyOf(await told(opened, opened.itemOf(event), event), opened, secret);
}

export function value(opened, { event, ...o }, secret) {
  const x = opened.itemOf(event);
  if (x.kind === 'wasm') {
    const { name, module, args, value: result, threw, memory } = x;
    const data = fromPage('value', { name, arguments: args, value: result, memory });
    return { event, module, ...(threw && { threw }), data };
  }
  const raw = opened.session.raws.get(x.id);
  if (!raw) throw new Error(`Event ${event} has no value here: it was not recorded, or it had to make room`);
  const args = raw.args?.map((v, n) => ({ value: v, kind: raw.kinds?.[n] }));
  return valueOf({ event, x, f: { value: raw.value, valueKind: raw.kind, arguments: args } }, o, secret);
}

const textOf = (script) => (typeof script.source === 'string' ? script.source : undefined);

export function source(opened, { event, caller = 1, around }, apart) {
  const callers = callersOf(opened.itemOf(event));
  const w = callers[caller - 1];
  if (!w) throw new Error(`Event ${event} has ${callers.length} known callers`);
  const script = opened.session.scripts[w.script];
  if (!script) throw new Error('The code at this place was not recorded');
  const s = { id: opened.scriptOf(script).script, kind: script.kind };
  if (s.kind === 'wasm') return sourceAt({ event, w, s });
  const text = textOf(script);
  const at = offsetOf(text, w, { line: script.line, col: script.column });
  if (at === null) throw new Error(`Script ${s.id} has no line ${w.line}, column ${w.column}`);
  return sourceAt({ event, w, s, text, at }, around, apart);
}

// Of a hidden site only the place in the list remains, so that the others keep their numbers. That is no script.
const shownScripts = ({ session }) => session.scripts.filter((s) => !s.veiled);

export function scripts(opened, { kind, after = 0, limit = 50 }) {
  const all = shownScripts(opened)
    .map((s) => ({ s, ...opened.scriptOf(s) }))
    .filter((x) => !kind || x.s.kind === kind);
  const list = all.filter((x) => x.script > after);
  const rows = list.slice(0, limit).map(({ s, script }) => ({
    script,
    page: pageNumber(opened, s.page),
    kind: s.kind,
    url: s.url,
    size: s.source?.length ?? 0,
    ...(s.maker && { made_by: by(s.maker) }),
    ...(s.failed && { failed: 'syntax error; it never ran' }),
    ...(s.world && { extension: s.world }),
  }));
  const left = opened.session.scripts.filter((s) => s.veiled && (!kind || s.kind === kind)).length;
  return {
    total: all.length,
    ...(left && {
      left_out: left,
      left_out_are: 'scripts of a site the person has hidden from agents, or of a private window',
    }),
    scripts: rows,
    ...(list.length > limit && { more: `after: ${rows.at(-1).script}` }),
  };
}

function sendAt(opened, event) {
  const item = opened.itemOf(event);
  if (item.kind !== 'send') throw new Error(`Event ${event} is not a request`);
  return item;
}
function headersOf(list, secret) {
  const all = {};
  for (const [name, value] of list ?? []) {
    const shown = SECRET_HEADER.test(name) ? secret(value) : value;
    all[name] = Object.hasOwn(all, name) ? `${all[name]}\n${shown}` : shown;
  }
  return fromPage('header', all);
}

export async function request(opened, { event }, secret) {
  const item = sendAt(opened, event);
  const kept = opened.session.bodies.get(item.id);
  const messages = (kept?.messages ?? []).map((m) => ({
    did: m.sent ? 'sent' : 'received',
    size: m.size ?? m.bytes.length,
    data: fromPage('body', { text: new TextDecoder().decode(m.bytes.subarray(0, 500)) }),
  }));
  return {
    request: whyOf(await told(opened, item, event), opened, secret),
    received: item.received,
    ...(item.done ? { length: item.took } : { missing: 'The request has not ended yet' }),
    req_headers: headersOf(item.sentHeaders, secret),
    resp_headers: headersOf(item.headers, secret),
    ...(messages.length && { messages: limited(messages, 50, item.messages ?? messages.length) }),
    next: 'body(recording, event, part) reads what was sent or the answer.',
  };
}

async function bytesOf(opened, { event, script, part = 'answer' }) {
  if ((event === undefined) === (script === undefined)) throw new Error('Give an event or a script');
  if (script !== undefined) {
    const found = opened.session.scripts.find((s) => opened.scriptOf(s).script === script);
    if (!found) throw new Error(`No script ${script}`);
    return { bytes: Buffer.from(found.source ?? ''), language: found.kind === 'wasm' ? undefined : 'script' };
  }
  const item = sendAt(opened, event);
  const kept = opened.session.bodies.get(item.id);
  if (!item.done) throw new Error(`Request ${event} has not ended yet`);
  if (!kept) throw new Error(`Request ${event} has no body here: it had none, or it had to make room`);
  if (part === 'sent') return { bytes: kept.upload };
  const type = item.headers?.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
  const bytes = kept.packed ? await unpackLater(kept.packed, kept.body) : kept.body;
  if (!bytes) throw new Error(`The answer is packed as ${kept.packed} and could not be opened`);
  return { bytes, language: /(html|css|script)/.exec(type)?.[1] };
}

export async function body(opened, { offset = 0, length = 8000, ...o }, apart) {
  const { bytes, language } = await bytesOf(opened, o);
  return bodyPart(Buffer.from(bytes), { language: apart ? language : undefined, offset, length });
}

// Positions here are bytes, so a blanked character must stay as long as it was.
function blank(bytes, language) {
  const text = bytes.toString('utf8');
  if (Buffer.byteLength(text) !== bytes.length) return { bytes, comments: [] };
  const { comments } = separate(text, language);
  const out = Buffer.from(bytes);
  let [done, at] = [0, 0];
  for (const c of comments) {
    at += Buffer.byteLength(text.slice(done, c.offset));
    done = c.offset;
    c.offset = at;
    const end = at + Buffer.byteLength(c.text);
    for (let i = at; i < end; i++) if (out[i] !== 10 && out[i] !== 13) out[i] = 32;
  }
  return { bytes: out, comments };
}

// With a `language` the comments are taken out of the code and listed beside it.
export function bodyPart(all, { language, offset, length }) {
  const binary = all.includes(0);
  const { bytes, comments } = language && !binary ? blank(all, language) : { bytes: all, comments: [] };
  const part = bytes.subarray(offset, offset + length);
  const encoding = binary ? 'hex' : 'utf8';
  return {
    size: all.length,
    offset,
    encoding,
    data: part.toString(encoding),
    more: offset + part.length < all.length,
    ...inPart(comments, offset, offset + length),
  };
}
