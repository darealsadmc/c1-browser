// What a page sent in one run, and what of it can be compared with other runs of the same page.
import { bodyOf, fields, messageOf, shapeOf } from './diff.js';
import { movedRequests } from './request-moves.js';

// A name of the page cannot stand here: it comes behind "query" or "body".
const OF_THE_REQUEST = /^\S+ \S+#\d+ (status|header\.(.+))$/;
const headerOf = (field) => OF_THE_REQUEST.exec(field)?.[2];
const listed = (text) => new Set(text.split(' '));
// Headers that Chromium lets no script set. They say nothing about the page.
const FORBIDDEN = listed(
  'accept-charset accept-encoding access-control-request-headers access-control-request-method connection content-length cookie cookie2 date dnt expect host keep-alive origin set-cookie te trailer transfer-encoding upgrade user-agent via',
);
const isForbidden = (header) => FORBIDDEN.has(header) || header.startsWith('sec-');
// Headers that a script can set and that the browser sets too. The browser does it on the way to the server, which no
// request of a replay goes: what a replay has under such a name was set in the page.
const SHARED = listed(
  'accept accept-language cache-control if-modified-since if-none-match pragma priority purpose range upgrade-insecure-requests x-client-data',
);
const isSharedHeader = (header) => SHARED.has(header) || header.startsWith('proxy-');
// Set in the page through its address or the options of fetch, but it can be shortened on the way to the server.
const isReferer = (field) => headerOf(field) === 'referer';

const COOKIE = '(cookie) '; // No method of a request looks like this
// Not every recording has it, or it can be of the browser there.
const isShared = (field) => field.startsWith(COOKIE) || isReferer(field) || isSharedHeader(headerOf(field) ?? '');
const isHeader = (field) => headerOf(field) !== undefined;

// Differences that no field shows. diff.js puts a name of the page with a bracket in quotes, so none ends like these.
const [REQUEST, ORDER, BYTES, PLACE] = [' (request)', ' (order of names)', ' (bytes)', ' (order of requests)'];
const isShape = (field) => [REQUEST, ORDER, BYTES, PLACE].some((end) => field.endsWith(end));
export const isValue = (field) => !isShape(field);

const LOST = Symbol('lost'); // Bodies that were sent and not recorded
const REQUESTS = Symbol('requests'); // In their order

// Field -> value, and beside them the shapes.
export function sentIn(store, id) {
  const all = fields(store, id);
  const { order, bytes, lost, requests } = shapeOf(all);
  const out = { [LOST]: lost, [REQUESTS]: requests };
  for (const [field, value] of Object.entries(all)) {
    const [, what, header] = OF_THE_REQUEST.exec(field) ?? [];
    if (what === 'status') out[field.slice(0, -' status'.length) + REQUEST] = 'sent';
    else if (header === undefined || !isForbidden(header)) out[field] = value;
  }
  for (const [at, names] of Object.entries(order)) out[at + ORDER] = JSON.stringify(names);
  for (const [at, summary] of Object.entries(bytes)) out[at + BYTES] = summary;
  for (const { name, value, domain, path, httpOnly } of cookiesOf(store, id)) {
    if (!httpOnly) out[`${COOKIE}${domain}${path} ${name}`] = value;
  }
  return out;
}
// Those that the browser held at the end. A replay sends no request, so no header shows them.
const cookiesOf = (store, id) => JSON.parse(store.instance(id)?.cookies ?? '[]');

const sorted = (names) => JSON.stringify(JSON.parse(names).sort());

// The recorded run as a replay could have sent it, for the names that say something else there than in a replay.
export function asReplayed(recorded, plain) {
  const out = { ...recorded };
  for (const name of new Set([recorded, plain].flatMap(Object.keys))) {
    if (!isShared(name)) continue;
    if (!Object.hasOwn(plain, name)) delete out[name];
    else if (isReferer(name) || !Object.hasOwn(recorded, name)) out[name] = plain[name];
  }
  return out;
}

// Messages that the recorded run sent and no replay, because a replay opens no socket. They say nothing about a change.
// Gives { recorded, missed }: the run without them, and how many there are, through which connections.
function withoutMissed(recorded, replays, where) {
  const messagesIn = (run) => new Set(Object.keys(run).flatMap((field) => messageOf(field)?.message ?? []));
  const sent = new Set(replays.flatMap((run) => [...messagesIn(run)]));
  const isMissed = (field) => messageOf(field) !== undefined && !sent.has(messageOf(field).message);
  const all = Object.keys(recorded).filter(isMissed);
  const meant = all.filter((field) => field.includes(where)).map(messageOf);
  return {
    recorded: Object.fromEntries(Object.entries(recorded).filter(([field]) => !isMissed(field))),
    missed: {
      messages: new Set(meant.map((m) => m.message)).size,
      connections: [...new Set(meant.map((m) => m.connection))],
    },
  };
}

// What one run did not record says nothing about any of them, so none has it: { runs, bodies: requests without one }.
function withoutLost(runs, where) {
  const lost = new Set(runs.flatMap((run) => [...(run[LOST] ?? [])]));
  if (!lost.size) return { runs, bodies: [] };
  const isKnown = ([field]) => !lost.has(bodyOf(field));
  return {
    runs: runs.map((run) => Object.fromEntries(Object.entries(run).filter(isKnown))),
    bodies: [...lost].filter((at) => at.includes(where)).map((at) => at.slice(0, -' body'.length)),
  };
}

// The runs as they can be compared: { before, after, missed }. `before` are the recorded run and the ones with nothing
// changed, `missed` what is left out: { messages, connections, bodies }.
export function toCompare(all, changed, where = '') {
  const { runs, bodies } = withoutLost([...all, changed], where);
  const [first, ...plain] = runs.slice(0, -1);
  const after = runs.at(-1);
  const { recorded, missed } = withoutMissed(first, [...plain, after], where);
  const moved = movedRequests([...all, changed].map((run) => run[REQUESTS] ?? []));
  const told = [asReplayed(recorded, plain[0]), ...plain, after].map((run, n) => ({
    ...run,
    ...Object.fromEntries(moved.map(({ at, places }) => [at + PLACE, places[n]])),
  }));
  return { before: told.slice(0, -1), after: told.at(-1), missed: { ...missed, bodies } };
}
export const isAnyMissed = ({ messages, bodies }) => messages > 0 || bodies.length > 0;

// The names that say something about these runs: all fields, and a shape only where it is another one and nothing else
// tells why. `before` are runs with nothing changed. `unsure`: names whose value is not known in `after`.
export function comparable(before, after, unsure) {
  const runs = [...before, after];
  const doubtful = new Set(unsure);
  const names = [...new Set(runs.flatMap(Object.keys))];
  const isOther = (name) => doubtful.has(name) || runs.some((run) => run[name] !== runs[0][name]);
  // A recording of another kind may not have the headers, which is no difference in what the page did.
  const isKept = (name) => !isHeader(name) || new Set(before.map((run) => Object.hasOwn(run, name))).size === 1;
  const values = names.filter((name) => isValue(name) && isKept(name));
  const others = values.filter(isOther);
  const told = [];
  const add = (end, isTold) => {
    const shapes = names.filter((name) => name.endsWith(end) && isOther(name));
    told.push(...shapes.filter((name) => isTold(name.slice(0, -end.length), name)));
  };
  const isExplained = (at) => [...others, ...told].some((name) => name.startsWith(at));
  add(REQUEST, (at) => !isExplained(`${at} `));
  // Names that came or went are told as fields.
  add(ORDER, (at, name) => runs.every((run) => run[name]) && new Set(runs.map((run) => sorted(run[name]))).size === 1);
  add(PLACE, () => true);
  add(BYTES, (at) => !isExplained(at) && !isExplained(at.replace(/ (query|body)$/, REQUEST)));
  return [...values, ...told];
}
