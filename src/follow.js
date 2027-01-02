// Where the things a page read went, what a request holds and what packed it, and what is new since the last visit: the
// answers of the C1 page (flows.js and visits.js), in words for the command line and for agents.
import { by, line, place } from './overview.js';
import { LIVE } from './running.js';
import { both } from './untrusted.js';
import { MOST_VALUES, onlyCounted } from './property-reads.js';
import { compare, MOST_NAMES, Visits } from './visits.js';

const SHOWN = 20;
const KINDS = new Set(['take', 'send', 'store', 'message', 'wasm']);
const SAME_VALUE =
  'This compares values, it does not follow them through the code. sure: true means the value is too long to be the same by accident; false means it may be. Neither proves the way it took.';
const PACKED = {
  sure: 'Every byte of the packed fields came out of these steps, and what each was given is known.',
  open: 'Nothing in it looks packed: the fields are words, names and numbers. What a number or short name means is not checked.',
  partly: 'These made a part of it. missing says which parts nobody was seen making.',
  opened:
    'Packed in ways that are known: opened names the layers of each field. No call of the browser was seen making it.',
  closed: 'Not known, looks packed: closed has the numbers.',
  undecided: 'It cannot be told whether some fields are packed: undecided has them and why.',
  probably: 'These ran just before in one of the same functions, but what they made is not what was sent.',
  unknown: 'The site used code of its own, not what the browser offers for this.',
};

export const pageNumber = (opened, id) => opened.pages.findIndex((p) => p.id === id) + 1 || null;
export function pageAt(opened, number) {
  const page = opened.pages[number - 1];
  if (!page) throw new Error(`This recording has ${opened.pages.length} pages`);
  return page;
}
export const itemLine = (opened, item, more) =>
  line(item, {
    event: opened.eventOf(item),
    ms: Math.round(item.at - opened.started),
    page: pageNumber(opened, item.page),
    ...(item.worker && { worker: item.worker }),
    ...(item.world && { extension: item.world }),
    ...more,
  });

const sumOf = (items, name) => items.reduce((n, i) => n + (i[name] ?? 0), 0);
// What is missing of the messages of data channels, in one or in all of them.
function messageGaps(items) {
  const [left, unread, cut] = ['leftMessages', 'unreadMessages', 'cutMessages'].map((name) => sumOf(items, name));
  return [
    left && `${left} messages of data channels had to make room; readings were looked for in them when they came`,
    unread && `${unread} messages of data channels came too fast and were not looked through for readings`,
    cut && `Only the first part was recorded of ${cut} messages of data channels`,
  ].filter(Boolean);
}

const counted = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
// What is there of private windows, and that an agent never sees it.
function privateGaps({ pages, requests, cookies } = {}) {
  const left = [
    pages && counted(pages, 'page'),
    requests && counted(requests, 'request'),
    cookies && counted(cookies, 'cookie'),
  ];
  const said = left.filter(Boolean).join(', ');
  return said ? [{ what: 'hidden', detail: `private windows are left out, agents never see them: ${said}` }] : [];
}

// What a reader has to know before trusting that something is missing.
export function gapsOf(opened) {
  const { problems, dropped, items, unknownPlaces: left, unasked, leftPrivate, justBefore } = opened.session;
  const gaps = (opened.live?.gaps ?? []).map((detail) => ({ what: 'recording', detail }));
  gaps.push(...problems.slice(0, SHOWN).map((detail) => ({ what: 'recording', detail })));
  if (problems.length > SHOWN) gaps.push({ what: 'recording', detail: `${problems.length - SHOWN} more problems` });
  if (dropped.values) gaps.push({ what: 'memory', detail: `${dropped.values} old values had to make room` });
  if (dropped.bodies) gaps.push({ what: 'memory', detail: `${dropped.bodies} old request bodies had to make room` });
  const unwritten = sumOf(
    items.filter((i) => i.kind === 'console'),
    'left',
  );
  if (unwritten) gaps.push({ what: 'recording', detail: `${unwritten} lines of the console were only counted` });
  const rest = onlyCounted(items);
  if (rest)
    gaps.push({
      what: 'recording',
      detail: `${rest} reads by name gave values that are only counted: of one line the first ${MOST_VALUES} different ones are told`,
    });
  if (left)
    gaps.push({
      what: 'hidden',
      detail: `${left} ${left === 1 ? 'frame or worker' : 'frames or workers'} of an unknown site left out`,
    });
  gaps.push(...privateGaps(leftPrivate));
  if (unasked?.alone)
    gaps.push({
      what: 'hidden',
      detail: `${unasked.alone} ${unasked.alone === 1 ? 'cookie' : 'cookies'} left out: no record says which request set it`,
    });
  if (unasked?.requests)
    gaps.push({
      what: 'hidden',
      detail: `${unasked.requests} ${unasked.requests === 1 ? 'request' : 'requests'} left out: no record says which page asked`,
    });
  for (const [name, n] of Object.entries(justBefore ?? {}))
    if (n)
      gaps.push({
        what: 'hidden',
        detail: `${n} ${n === 1 ? name.slice(0, -1) : name} of shown pages left out, just before their tab went to a hidden site`,
      });
  gaps.push(...messageGaps(items).map((detail) => ({ what: 'memory', detail })));
  return gaps;
}
export function heading(opened) {
  const { instance, older, live } = opened;
  if (live) return { recording: LIVE, about: 'The browser that is open now. Its event numbers count until it closes.' };
  return {
    ...(instance === undefined ? { about: 'Event numbers only count inside this recording.' } : { instance }),
    ...(older?.length && { note: `The folder has ${older.length} older recordings; this is the newest` }),
  };
}

export const limited = (list, limit, total = list.length) => ({
  total,
  items: list.slice(0, limit),
  ...(total > limit && { left_out: total - Math.min(limit, list.length) }),
});

// Why a field does not count as readable: what was measured, and the limits it is compared with.
const MOST_CLOSED = 40;
const fieldOf = ({ at, isName }) => ({ field: at || 'body', ...(isName && { in_the_name: true }) });
const measuredField = ({ at, is, isBytes, isName, ...numbers }) => ({
  ...fieldOf({ at, isName }),
  ...(isBytes && { bytes: true }),
  ...numbers,
});

const foundIn = ({ is, digits, as_long_as: like, looked_at: looked, numbers, bits }) =>
  ({
    short: 'too short to tell',
    cut: `only the first ${looked} values were looked at`,
    numbers:
      bits === 8
        ? `${numbers} whole numbers below 256 that change by chance, but not as the bytes of a cipher do`
        : `${numbers} whole numbers that lie evenly in ${bits} bits: ids, or the words of a cipher`,
    digest: `${digits} hex digits, as long as ${like} digest`,
    uuid: `${digits} hex digits, as long as ${like}`,
  })[is];
const undecidedField = ({ at, is, isName, as_long_as: like, ...measured }) => ({
  ...fieldOf({ at, isName }),
  found: foundIn({ is, as_long_as: like, ...measured }),
  ...(is === 'short' ? shortOf(measured) : measured),
});
const shortOf = ({ length, signs, bits, limit }) => ({ length, signs, bits, limit });

function packedBy(
  opened,
  { sure, steps, busy, state, why = [], undecided = [], opened: layers, fields = [], isNear, left },
) {
  const eventAt = (id) => opened.eventOf(opened.session.items[id - 1]);
  const step = ({ id, name, who }) => {
    const event = eventAt(id);
    return both({ event, what: name, who: place(who) }, { event, api: name, who: by(who) });
  };
  const made = steps.length && !isNear ? 'partly' : undefined;
  const how = sure ? 'sure' : state === 'readable' ? 'open' : (made ?? (isNear ? 'probably' : undefined));
  const last = { packed: 'opened', unknown: 'closed', undecided: 'undecided' }[state] ?? 'unknown';
  return {
    sure,
    state,
    note: PACKED[how ?? last],
    steps: steps.map(step),
    ...(layers && { opened: layers.map(({ how, ...of }) => ({ ...fieldOf(of), layers: how })) }),
    ...(why.length && { closed: limited(why.map(measuredField), MOST_CLOSED) }),
    ...(undecided.length && { undecided: limited(undecided.map(undecidedField), MOST_CLOSED) }),
    ...(fields.length && { fields: fields.map((f) => fieldBy(f, eventAt)) }),
    ...(left && { fields_left_out: left }),
    ...(busy && { ran_longest_before: { event: eventAt(busy.id), who: by(busy.who), ms: Math.round(busy.ms) } }),
  };
}

// The calls that made one field, and the stretches of it, or of what a call was given, that none of them made.
function fieldBy({ at, size, sure, steps, missing, isCut }, eventAt) {
  const gap = ({ from, to, of, given_to: call, made_by: chance, why }) => ({
    ...{ from, to, of },
    ...(call && { given_to: eventAt(call) }),
    ...(chance && { random_from: eventAt(chance) }),
    ...(why && { measured: measuredField({ at: '', ...why }) }),
  });
  return {
    ...{ field: at || 'body', size, sure, events: steps.map(eventAt) },
    ...(missing.length && { missing: missing.slice(0, SHOWN).map(gap) }),
    ...(isCut && { cut: `Only the last ${steps.length} steps are here` }),
  };
}

function holeOfCall({ args, memory, cut }) {
  if (!args) return 'This call was only counted: what it was given was not recorded';
  if (cut) return 'The call has more arguments or results than were recorded';
  if (!memory) return 'No memory was recorded with this call, so a text that it was given would not show';
  return 'Memory is recorded for one pair of arguments that looks like address and length, and only its first 256 bytes';
}
// Pages and requests decide how many values they have, so there is an end to what is compared.
function cutBy(full, { kind }) {
  if (full) return 'This page read more values than are compared; later ones are missing here';
  if (kind === 'take') return 'Something this page sent holds more values than are compared; this reading can be among the later ones'; // prettier-ignore
  return 'This holds more values than are compared; readings in the later ones are missing here';
}
const MESSAGES =
  'What was sent here are messages. holds has the readings in them; which calls packed each one is not looked for';
// What stood in the way of a full answer about this one event.
function holesOf(opened, item) {
  const { raws, bodies } = opened.session;
  if (item.kind === 'send') {
    if (!item.done && item.method !== 'WebRTC')
      return 'The request has not ended yet, so what it holds is not compared; ask again';
    if (bodies.get(item.id)?.messages) return [MESSAGES, ...messageGaps([item])].join('. ');
    if (item.unfinished) return 'The request had not ended when the recording did, so its body can be cut';
    if (item.sentCut) return 'Part of what was sent was lost, so more can be in it';
    return item.sent && !bodies.has(item.id) ? 'What was sent is no longer in memory' : undefined;
  }
  if (item.kind === 'wasm') return holeOfCall(item);
  return raws.has(item.id) ? undefined : 'The value of this event was not recorded or is no longer in memory';
}

// One event. For a reading: everything it went into. For a request, cookie or message: the readings in it.
export async function followEvent(opened, { event, limit = SHOWN }) {
  const { session } = opened;
  const item = opened.itemOf(event);
  if (!KINDS.has(item.kind))
    throw new Error('Only readings, requests, cookies, messages and WASM calls can be followed');
  const { into, holds, total, packed, full, cut } = await session.flows(item.id);
  const target = ({ to, ...hit }) => itemLine(opened, session.items[to - 1], hit);
  const reading = ({ from, field, how, sure, recorded, message }) =>
    itemLine(opened, session.items[from - 1], { field, how, sure, recorded, ...(message && { message }) });
  const hole = holesOf(opened, item);
  return {
    ...heading(opened),
    ...(item.kind === 'take' ? { reading: itemLine(opened, item) } : { followed: itemLine(opened, item) }),
    ...(item.kind === 'take' && { went_into: limited(into.map(target), limit, total.into) }),
    ...(holds.length || item.kind !== 'take' ? { holds: limited(holds.map(reading), limit, total.holds) } : {}),
    ...(packed && { packed: packedBy(opened, packed) }),
    ...(hole && { missing: hole }),
    ...((full || cut) && { cut: cutBy(full, item) }),
    note: SAME_VALUE,
    gaps: gapsOf(opened),
  };
}

// The same address without its fields, as visits.js counts it.
const sameAddress = (a, b) => Visits.key(a) === Visits.key(b);
const earlierIn = (opened, url, before) =>
  opened.pages.filter((p) => sameAddress(p.url, url) && p.since < before).sort((a, b) => b.since - a.since)[0];

// The visit before this one: in the recording that was named, in this one, or in the newest saved session before it.
function visitBefore(store, open, opened, page, against) {
  if (against !== undefined) {
    const other = open(against);
    const found = earlierIn(other, page.url, Infinity);
    if (!found) throw new Error('That recording has no visit to this page');
    return { opened: other, page: found };
  }
  const here = earlierIn(opened, page.url, page.since);
  if (here) return { opened, page: here };
  const mayHold = ({ id, config, started }) =>
    id !== opened.instance &&
    Date.parse(started) < page.since &&
    (JSON.parse(config ?? '{}').pages ?? []).some((p) => sameAddress(p.url, page.url));
  for (const { id } of store.all('SELECT id, config, started FROM instances ORDER BY id DESC').filter(mayHold)) {
    try {
      const other = open(id);
      const found = earlierIn(other, page.url, page.since);
      if (found) return { opened: other, page: found };
    } catch {} // Saved without a recording, so there is nothing to compare with.
  }
  return null;
}

/** Of lists too long to be kept: what is behind their first names. */
export const behindTheList = (others) =>
  `Too many ${others.join(' and ')} to keep them all: behind the first ${MOST_NAMES} there are other ones than last time, and which is not known`;

function changeSince(store, open, opened, page, against) {
  const before = visitBefore(store, open, opened, page, against);
  if (!before) return { note: 'No earlier recording of this page was found' };
  const [old, now] = [before.opened.session.visit(before.page.id).summary, opened.session.visit(page.id).summary];
  const { since, same, others, ...lists } = compare(old, now);
  return {
    since: new Date(since).toISOString(),
    ...(before.opened.instance && { instance: before.opened.instance }),
    ...(others && { cut: behindTheList(others) }),
    same,
    ...lists,
  };
}

// Everything at once: which readings left the computer, by host, and what is new since the last visit.
export async function followAll(store, open, opened, { page, against, limit = SHOWN }) {
  const { session, pages } = opened;
  const wanted = page === undefined ? pages : [pageAt(opened, page)];
  const eventsOf = (ids) => ids.slice(0, limit).map((id) => opened.eventOf(session.items[id - 1]));
  const rows = (list) =>
    limited(
      list.map(({ host, names, requests }) => ({
        host,
        readings: names,
        requests: requests.length,
        events: eventsOf(requests),
      })),
      limit,
    );
  const all = [];
  for (const p of wanted) {
    all.push({
      page: pageNumber(opened, p.id),
      url: p.url,
      went_to: rows(await session.left(p.id)),
      since_last_visit: changeSince(store, open, opened, p, against),
    });
  }
  const lonely = page === undefined ? await session.left(undefined, true) : [];
  const unknown = lonely.length > 0 && { unknown_page: { went_to: rows(lonely) } };
  return { ...heading(opened), pages: all, ...unknown, note: SAME_VALUE, gaps: gapsOf(opened) };
}
