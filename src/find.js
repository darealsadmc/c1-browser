// One question, every place of a recording that touched a value or a name.
import { isSure } from './flows.js';
import { couldHide } from './blind-spots.js';
import { cutOf } from './cut-values.js';
import { gapsOf, heading, itemLine, limited, pageAt, pageNumber } from './follow.js';
import { GROUPS, occurrences } from './occurrences.js';
import { onlyCounted } from './property-reads.js';
import { SECRET_HEADER } from './secret-headers.js';
import { fromPage } from './untrusted.js';
import { DIGESTS } from './digests.js';
import { fieldsOf, uploadOf } from './sent.js';
import { OPENED, textOf, unpackedLater } from './unwrap.js';
import { Wanted } from './wanted.js';

const SHOWN = 10;
const NOT_THERE =
  'Nothing found does not mean it is not there: the page can have encrypted it, hashed it with other values, cut it, or packed it in a way of its own. follow and payload tell what a request was made of';
const closedRow = ({ field, ...row }) => ({ ...row, ...(field && { data: fromPage('body', { field }) }) });
const SHORT = 'This text is short, so some of these places can hold it by accident';

// The way a person counts: the opposite of offsetOf in overview.js.
export function positionOf(text, offset, { line = 0, column = 0 } = {}) {
  const end = /\r\n|[\n\r\u2028\u2029]/g;
  let [lines, start] = [0, 0];
  while (end.exec(text) && end.lastIndex <= offset) {
    lines++;
    start = end.lastIndex;
  }
  return { line: (line || 0) + lines + 1, column: offset - start + 1 + (lines ? 0 : column || 0) };
}

export function scriptHit(opened, { script, count, more, places, copies, inAddress }) {
  const isText = typeof script.source === 'string';
  return {
    ...opened.scriptOf(script),
    page: pageNumber(opened, script.page),
    kind: script.kind,
    url: script.url,
    count,
    ...(inAddress && { in_address: true }),
    ...(more && { note: 'There are more; counting stopped' }),
    ...(copies && { copies }),
    places: places.map(({ offset, near, how }) => ({
      ...(isText && positionOf(script.source, offset, script)),
      offset,
      ...(how && { how }),
      near: fromPage('script', { text: near }),
    })),
  };
}

// Values of cookies and stored data are kept from agents, but not that they hold the text.
const isPrivate = (item, hit) =>
  (hit.where !== 'name' && (item.kind === 'store' || item.group === 'Storage')) ||
  SECRET_HEADER.test((/header$/.test(hit.where) && hit.field?.split(' ')[0]) || '');

export function hitOf(item, hit, secret) {
  const { where, field, how, near } = hit;
  const shown = isPrivate(item, hit) ? secret(near) : near;
  // A name is already in the line above it.
  return { where, ...(field && { field }), how, ...(where !== 'name' && { near: fromPage('value', { text: shown }) }) };
}

// The same line doing the same thing is one row with a number of times.
function rowsOf(opened, list, secret) {
  const key = ({ item, hits }) => {
    const { url, line, column } = item.who ?? {};
    const name = item.kind === 'send' ? item.id : item.name;
    return JSON.stringify([name, item.how, item.page, url, line, column, hits.map((h) => [h.where, h.field, h.how])]);
  };
  return [...Map.groupBy(list, key).values()].map((same) => {
    const [{ item, hits }] = same;
    return itemLine(opened, item, {
      ...(same.length > 1 && { times: same.length, last_event: opened.eventOf(same.at(-1).item) }),
      found_in: hits.slice(0, SHOWN).map((h) => hitOf(item, h, secret)),
      ...(hits.length > SHOWN && { left_out: hits.length - SHOWN }),
    });
  });
}

// What could hold the text and was not looked through.
export function unsearched(opened) {
  const { items, bodies, raws, scripts } = opened.session;
  const of = (n, what) => (n ? [`${n} ${what}`] : []);
  const sends = items.filter((i) => i.kind === 'send' && !i.own);
  const sum = (list, name) => list.reduce((n, i) => n + (i[name] ?? 0), 0);
  return [
    ...of(sends.filter((i) => i.cut || i.sentCut || i.unfinished).length, 'requests of which part was not recorded'),
    ...of(sends.filter((i) => bodies.get(i.id)?.packed).length, 'answers that could not be unpacked'),
    ...of(sum(sends, 'leftMessages'), 'messages of data channels that are no longer in memory'),
    ...of(sum(sends, 'cutMessages'), 'messages of data channels of which only the first part was recorded'),
    ...of(
      [...raws.values()].filter((raw) => cutOf(raw?.kind)).length,
      'long values of which only the first part was recorded',
    ),
    ...of(onlyCounted(items), 'reads of a storage by name whose value is only counted'),
    ...of(scripts.filter((s) => s.source === undefined).length, 'scripts without a recorded text'),
  ];
}

const isReadable = /^(?:text|image|font|audio|video)\/|json|javascript|xml|wasm|html|css/i;
const isClosed = async (bytes) => bytes?.length && textOf(await unpackedLater(bytes)) === undefined;
// The parts of one request that could not be read: { where, field, size, holds }.
async function closedIn(session, item) {
  const kept = session.bodies.get(item.id);
  const out = [];
  const add = (where, bytes) => out.push({ where, size: bytes.length, holds: 'bytes' });
  const upload = await uploadOf(session, item);
  if (await isClosed(upload)) add('sent', upload);
  for (const { at, text, sealed, numbers } of await fieldsOf(session, item)) {
    const holds = sealed ? 'letters in an unknown packing' : 'numbers that can be bytes';
    if (sealed || numbers) out.push({ where: 'sent', field: at, size: text.length, holds });
  }
  for (const { sent, bytes } of kept?.messages ?? []) {
    if (await isClosed(bytes)) add(sent ? 'message sent' : 'message received', bytes);
  }
  const type = item.headers?.find(([name]) => /^content-type$/i.test(name))?.[1] ?? '';
  if (!isReadable.test(type) && (await isClosed(kept?.body))) add('answer', kept.body);
  return out;
}
// All of them, so that nobody takes "not found" for "not there".
export async function unopened(opened, { page } = {}) {
  const out = [];
  for (const item of opened.session.items) {
    if (item.kind !== 'send' || item.own || (page !== undefined && item.page !== page)) continue;
    const event = opened.eventOf(item);
    for (const part of await closedIn(opened.session, item)) out.push({ event, ...part });
  }
  return out;
}

export const pageOption = (opened, page) => (page === undefined ? {} : { page: pageAt(opened, page).id });

export async function find(opened, { text, exact, bytes, kind, page, limit = SHOWN }, secret = (v) => v) {
  const wanted = await new Wanted(text, exact, bytes ? 'bytes' : 'text').prepare();
  const groups = kind ? [kind] : GROUPS;
  const all = await occurrences(opened.session, wanted, { groups, addresses: true, ...pageOption(opened, page) });
  const sorted = Map.groupBy(
    all.sort((a, b) => a.at - b.at),
    (o) => o.group,
  );
  const shown = groups.map((group) => {
    const list = sorted.get(group) ?? [];
    if (group !== 'code') return [group, limited(rowsOf(opened, list, secret), limit)];
    const first = list.slice(0, limit).map((o) => scriptHit(opened, o));
    return [group, limited(first, limit, list.length)];
  });
  const missed = unsearched(opened);
  const closed = all.length || bytes ? [] : await unopened(opened, pageOption(opened, page));
  return {
    ...heading(opened),
    total: all.length,
    ...(!isSure(text) && { note: SHORT }),
    ...Object.fromEntries(shown.filter(([, rows]) => rows.total)),
    ...(missed.length && { not_searched: missed }),
    ...(!all.length && {
      looked_for: bytes
        ? 'These bytes, as they are'
        : `The text as it is and inside ${OPENED}; whole values also as ${DIGESTS}`,
      not_proven: closed.length ? `${NOT_THERE}, or in what could not be opened` : NOT_THERE,
      ...(closed.length && { could_not_open: limited(closed.map(closedRow), limit) }),
      could_hide: couldHide(opened.session, { ...pageOption(opened, page), kind, text: bytes ? undefined : text }),
    }),
    gaps: gapsOf(opened),
  };
}
