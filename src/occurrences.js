// Every place of a recording that holds a text: code, readings, requests, messages, cookies and WASM calls.
import { lettersIn } from './byte-text.js';
import { Buffer } from './platform.js';
import { insideCode } from './code-inside.js';
import { spelledOut } from './letters.js';
import { SECRET_HEADER } from './secret-headers.js';
import { fieldsOf } from './sent.js';
import { leavesLater, textOf, unpackedLater } from './unwrap.js';

export const GROUPS = ['code', 'readings', 'requests', 'messages', 'cookies', 'wasm_calls'];
const GROUP_OF = { take: 'readings', send: 'requests', message: 'messages', store: 'cookies', wasm: 'wasm_calls' };
const LAYERS = 3; // Of signs that stand for a letter: a script in a JSON text in a script
const LONGEST_NEAR = 80;
const PLACES = 3; // Told of each script, if nobody asks for more

const isBytes = (value) => Buffer.isBuffer(value) || value instanceof Uint8Array;

// How one recorded value, of any kind, holds it.
function inAny(wanted, value) {
  if (value === undefined || value === null) return undefined;
  if (!isBytes(value)) return wanted.inValue(String(value));
  const text = wanted.as === 'bytes' ? undefined : textOf(value);
  if (text !== undefined) return wanted.inValue(text);
  const [place] = wanted.placesInBytes(value).places;
  return place && { how: 'inside bytes', whole: false, near: place.near };
}
const LONGEST_OPENED = 4 << 20;
// The same where it can be inside JSON, base64 or another wrapping, with the way to it as the field.
async function inOpened(wanted, where, value) {
  const direct = inAny(wanted, value);
  if (direct || wanted.as !== 'text' || value === undefined || value === null) return found(where, direct);
  const text = isBytes(value) ? textOf(await unpackedLater(value)) : value;
  if (typeof text !== 'string' || text.length > LONGEST_OPENED) return [];
  return inFields(wanted, where, await leavesLater(text));
}
const found = (where, hit) => (hit ? [{ where, ...hit }] : []);
// The same in what a server sent, which can be HTML or a script that writes a letter in another way.
async function inAnswer(wanted, where, value) {
  const hits = await inOpened(wanted, where, value);
  if (hits.length || wanted.as !== 'text' || !value) return hits;
  const text = isBytes(value) ? textOf(await unpackedLater(value)) : value;
  let plain = typeof text === 'string' && text.length <= LONGEST_OPENED ? text : undefined;
  for (let layer = 0; layer < LAYERS && plain !== undefined; layer++) {
    plain = spelledOut(plain);
    const hit = plain !== undefined && wanted.inValue(plain);
    if (hit) return found(where, hit);
  }
  return [];
}

async function inReading(wanted, item, raw) {
  const args = raw?.args ?? [];
  const inArgs = await Promise.all(args.map((value, n) => inOpened(wanted, `argument ${n + 1}`, value)));
  return [
    ...found('name', wanted.inValue(item.name)),
    ...(await inOpened(wanted, 'value', raw?.value)),
    ...inArgs.flat(),
  ];
}

// Of a wrapped value only the innermost layer counts, not every wrapper around it.
function innermost(hits) {
  return hits.filter(
    (h) => !hits.some((other) => other !== h && (other.field ?? '').startsWith(h.field ?? '') && h.opened),
  );
}
// In base64 that does not open by itself, because too much can look like such a text when nobody looks for one.
function inLetters(wanted, text) {
  for (const letters of lettersIn(text)) {
    const hit = wanted.inValue(letters);
    if (hit) return hit;
  }
  return undefined;
}
function inFields(wanted, where, fields) {
  const hits = fields.flatMap(({ at, text, opened }) => {
    const hit = wanted.inValue(text);
    if (hit) return [{ where, ...(at && { field: at }), opened, ...hit }];
    const inside = opened ? undefined : inLetters(wanted, text);
    return inside ? [{ where, field: `${at} (base64)`.trim(), ...inside }] : [];
  });
  return innermost(hits).map(({ opened, ...h }) => h);
}
async function inHeaders(wanted, where, list = []) {
  const all = list.map(async ([field, value]) => {
    // Whoever collects texts has to know which of them nobody may see.
    const mine = (SECRET_HEADER.test(field) && wanted.forSecrets) || wanted;
    const hits = await inOpened(mine, where, value);
    if (hits.length) return hits.map((h) => ({ ...h, field: [field, h.field].filter(Boolean).join(' ') }));
    return found(where, wanted.inValue(field)).map((h) => ({ ...h, field }));
  });
  return (await Promise.all(all)).flat();
}

async function inRequest(wanted, item, session) {
  const kept = session.bodies.get(item.id);
  const fields = inFields(wanted, 'sent', await fieldsOf(session, item));
  const inPlain = (where, value) => found(where, inAny(wanted, value));
  const received = (kept?.messages ?? []).filter((m) => !m.sent);
  const answered = await Promise.all([
    inAnswer(wanted, 'answer', kept?.body),
    ...received.map((m) => inAnswer(wanted, 'message received', m.bytes)),
  ]);
  const later = { late: true }; // Known to the page only when the answer had come.
  return [
    ...(fields.some((f) => /^(address|path)/.test(f.field)) ? [] : found('address', wanted.inValue(item.url))),
    ...fields,
    // A name of a field, or a body that is no text.
    ...(fields.some((f) => /^(body|message)/.test(f.field)) ? [] : inPlain('body', kept?.upload)),
    ...(await inHeaders(wanted, 'request header', item.sentHeaders)),
    ...(await inHeaders(wanted, 'answer header', item.headers)).map((h) => ({ ...h, ...later })),
    ...answered.flat().map((h) => ({ ...h, ...later })),
  ];
}

function inCall(wanted, item) {
  const { memory } = item;
  const held = memory && (memory.text ?? Buffer.from(memory.hex, 'hex'));
  const plain = (value) => value?.replace(/^(-?\d+)n$/, '$1');
  return [
    ...found('name', wanted.inValue(item.name)),
    ...(item.args ?? []).flatMap((value, n) => found(`argument ${n + 1}`, wanted.inValue(plain(value)))),
    ...found('result', item.value === undefined ? undefined : wanted.inValue(plain(item.value))),
    ...found('memory', inAny(wanted, held)),
  ];
}

async function inItem(wanted, item, session) {
  const raw = session.raws.get(item.id);
  if (item.kind === 'take') return inReading(wanted, item, raw);
  if (item.kind === 'send') return inRequest(wanted, item, session);
  if (item.kind === 'wasm') return inCall(wanted, item);
  if (item.kind === 'message') return inOpened(wanted, 'value', raw?.value ?? item.value);
  return [...found('name', wanted.inValue(item.name)), ...(await inOpened(wanted, 'value', raw?.value))];
}

// What only stands there in another way, by the place where that begins.
async function insideScript(wanted, source, most) {
  const seen = new Map(); // Offset -> place, as one can be found in several layers
  for await (const { how, text, offsetOf } of insideCode(source)) {
    if (!wanted.inValue(text)) continue;
    const [place] = wanted.placesIn(text).places;
    const offset = offsetOf(place?.offset ?? 0);
    if (!seen.has(offset)) seen.set(offset, { offset, how, near: place?.near ?? text.slice(0, LONGEST_NEAR) });
  }
  return { count: seen.size, places: [...seen.values()].sort((a, b) => a.offset - b.offset).slice(0, most) };
}
// The same text runs in many frames, and is only looked through once.
async function* inScripts(wanted, scripts, places) {
  const seen = new Map();
  for (const script of scripts) {
    if (!script.source) continue;
    const { source } = script;
    const key = typeof source === 'string' ? source : source.toString('latin1');
    const known = seen.get(key);
    if (known) {
      known.copies++;
      continue;
    }
    const isText = typeof source === 'string';
    let hit = isText ? wanted.placesIn(source, places) : wanted.placesInBytes(source, places);
    if (isText && !hit.count && wanted.as === 'text') hit = await insideScript(wanted, source, places);
    const one = { group: 'code', at: script.at, script, copies: 0, ...hit };
    seen.set(key, one);
    yield one;
  }
}

// Scripts whose address holds it and that no request brought, such as one the page named with sourceURL.
function inAddresses(wanted, scripts, out) {
  const asked = new Set(out.filter((o) => o.item?.kind === 'send').map((o) => o.item.url));
  for (const script of scripts) {
    if (!script.url || asked.has(script.url) || !wanted.inValue(script.url)) continue;
    const known = out.find((o) => o.script === script);
    if (known) known.inAddress = true;
    else out.push({ group: 'code', at: script.at, script, copies: 0, count: 0, places: [], inAddress: true });
  }
}

// `addresses` looks at those of the scripts as well. `page` and `groups` leave out the rest, and `items` and `scripts`
// can be a choice somebody made. Requests the browser made for itself never count. `pause` is called again and again
// with the part that is done, and may take its time.
export async function occurrences(session, wanted, options = {}) {
  const {
    page,
    groups = GROUPS,
    items = session.items,
    scripts = session.scripts,
    places = PLACES,
    pause,
    addresses,
  } = options;
  const allowed = (x) => page === undefined || x.page === page;
  const out = [];
  const code = groups.includes('code') ? scripts.filter(allowed) : [];
  const all = code.length + items.length;
  let done = 0;
  for await (const one of inScripts(wanted, code, places)) {
    if (one.count) out.push(one);
    await pause?.(++done / all);
  }
  done = code.length;
  for (const item of items) {
    await pause?.(++done / all);
    const group = GROUP_OF[item.kind];
    if (!group || !groups.includes(group) || item.own || !allowed(item)) continue;
    const hits = await inItem(wanted, item, session);
    if (!hits.length) continue;
    // What an answer holds was not there before it had come.
    const at = hits.every((h) => h.late) ? item.at + (item.took ?? 0) : item.at;
    out.push({
      group,
      at,
      item,
      hits: hits.map(({ late, ...h }) => ({ ...h, ...(late && { came: item.at + (item.took ?? 0) }) })),
    });
  }
  if (addresses && wanted.as !== 'bytes') inAddresses(wanted, code, out);
  return out;
}
