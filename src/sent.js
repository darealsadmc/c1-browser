// What a request, cookie or message holds, field by field, with everything that wraps it opened.
import { Buffer } from './platform.js';
import { plainBase64 } from './byte-text.js';
import { formFields, leavesLater, textOf, unpackedLater } from './unwrap.js';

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

async function piecesOf(session, item) {
  if (item.kind !== 'send') {
    const value = session.raws.get(item.id)?.value;
    if (value === undefined || value === null) return [];
    return [['', typeof value === 'object' ? spelled(value) : value]];
  }
  const body = await uploadOf(session, item);
  const sent = (session.bodies.get(item.id)?.messages ?? []).filter((m) => m.sent);
  const messages = await Promise.all(sent.map((m) => unpackedLater(m.bytes)));
  return [
    ...addressOf(item.url),
    ...(body ? [['body', textOf(body) ?? '']] : []),
    ...messages.map((bytes) => ['message', textOf(bytes) ?? '']),
  ];
}

// Each is { at, text }, where `at` is the way to it, such as "body d (base64).ua".
export async function fieldsOf(session, item) {
  const pieces = await piecesOf(session, item);
  const fields = await Promise.all(pieces.map(([, value]) => leavesLater(value)));
  return fields.flatMap((list, n) =>
    list.map((leaf) => ({ ...leaf, at: [pieces[n][0], leaf.at].filter(Boolean).join(' ') })),
  );
}
