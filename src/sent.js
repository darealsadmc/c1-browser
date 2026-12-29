// What a request, cookie or message holds, field by field, with everything that wraps it opened.
import { Buffer } from './platform.js';
import { plainBase64 } from './byte-text.js';
import { cookiesSent } from './cookie-lines.js';
import { addressesOf } from './repeated.js';
import { formFields, leavesLater, textOf, unpackedLater } from './unwrap.js';

// What the browser writes into every request by itself. The page did not send its user agent there.
const OF_BROWSER =
  /^(accept|accept-(encoding|language)|authority|cache-control|connection|content-length|cookie|dnt|host|if-.*|origin|pragma|priority|proxy-.*|range|referer|sec-.*|te|upgrade.*|user-agent|:.*)$/i;

// One spelling for text and bytes, so that what one call made can be found again in what the next one was given.
export function spelled(value) {
  const base64 = (bytes) => plainBase64(Buffer.from(bytes).toString('base64'));
  if (typeof value !== 'string') return textOf(value) ?? base64(value);
  // Scripts keep bytes in strings, one per character.
  const holdsBytes = /[\x80-\xff]/.test(value) && !/[^\0-\xff]/.test(value);
  return holdsBytes ? base64(Uint8Array.from(value, (c) => c.charCodeAt(0))) : value;
}

export async function uploadOf(session, item) {
  const bytes = session.bodies.get(item.id)?.upload;
  if (!bytes?.length) return undefined;
  return unpackedLater(bytes); // Sites pack bodies with CompressionStream.
}

function addressOf(url) {
  if (!URL.canParse(url)) return [];
  const { pathname, search } = new URL(url);
  const parts = pathname.split('/').filter((part) => part.length > 4);
  return [['address', formFields(search.slice(1))], ...parts.map((part) => ['path', part])];
}

const messagesAsText = async (list) => {
  const all = await Promise.all(list.map((m) => unpackedLater(m.bytes)));
  return all.map((bytes) => ['message', textOf(bytes) ?? '']);
};

async function piecesOf(session, item) {
  if (item.kind !== 'send') {
    const value = session.raws.get(item.id)?.value;
    if (value === undefined || value === null) return [];
    return [['', typeof value === 'object' ? spelled(value) : value]];
  }
  const body = await uploadOf(session, item);
  const sent = (session.bodies.get(item.id)?.messages ?? []).filter((m) => m.sent);
  return [...addressOf(item.url), ...(body ? [['body', textOf(body) ?? '']] : []), ...(await messagesAsText(sent))];
}

const opened = (pieces) => Promise.all(pieces.map(([, value]) => leavesLater(value)));
const named = (pieces, lists) =>
  lists.flatMap((list, n) => list.map((leaf) => ({ ...leaf, at: [pieces[n][0], leaf.at].filter(Boolean).join(' ') })));

// Each is { at, text }, where `at` is the way to it, such as "body d (base64).ua". On the list: `isCut`, there are
// more, and `names`, the names of the fields in the same form.
export const fieldsOf = async (session, item) => fieldsIn(await piecesOf(session, item));
/** The same for some messages of a channel, whether the session still has them or not. */
export const fieldsOfMessages = async (list) => fieldsIn(await messagesAsText(list));
/** The same for the address alone. */
export const fieldsOfAddress = (item) => fieldsIn(addressOf(item.url));

async function fieldsIn(pieces) {
  const lists = await opened(pieces);
  const [names, empty] = ['names', 'empty'].map((what) =>
    named(
      pieces,
      lists.map((list) => list[what] ?? []),
    ),
  );
  return Object.assign(named(pieces, lists), { names, empty }, lists.some((list) => list.isCut) && { isCut: true });
}

/** The same for the headers a page gave a request, and for its cookies: "header x-id", "cookie sid (base64).ua". */
export async function headFieldsOf({ sentHeaders = [] }) {
  const own = sentHeaders.filter(([name]) => !OF_BROWSER.test(name));
  const pieces = [
    ...own.map(([name, value]) => [`header ${name.toLowerCase()}`, value]),
    ...cookiesSent(sentHeaders).map(([name, value]) => [`cookie ${name}`, value]),
  ];
  // Two cookies of one name come from different paths or domains.
  const addresses = addressesOf(pieces.map(([name]) => name));
  const all = await opened(pieces);
  const lists = all.map((list, n) => {
    const [name] = pieces[n];
    return addresses[n] === name ? list : list.map((leaf) => (leaf.at ? leaf : { ...leaf, name }));
  });
  return named(
    pieces.map(([, value], n) => [addresses[n], value]),
    lists,
  );
}
