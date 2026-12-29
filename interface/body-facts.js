// What stands above a body: its type and packing as the headers say them, and the SHA-256 of its bytes.
import { count, el } from './format.js';

const valueOf = (headers, name) => headers?.find(([key]) => key.toLowerCase() === name)?.[1];

/** { type, encoding, sha256, digested, isCut } of one half of a request. The digest is one of `digested` bytes. */
export async function bodyFacts(item, isSent, bytes, digest) {
  const headers = isSent ? item.sentHeaders : item.headers;
  return {
    type: valueOf(headers, 'content-type'),
    encoding: valueOf(headers, 'content-encoding'),
    sha256: globalThis.crypto?.subtle && (await digest(bytes)),
    digested: bytes.length,
    isCut: !!(isSent ? item.sentCut : item.cut),
  };
}

export function factsLine({ type, encoding, sha256, digested, isCut }, isSent) {
  const packed = encoding && encoding !== 'identity';
  const of = isSent ? 'as they were sent' : packed ? `after ${encoding}` : 'as they came';
  const title = `SHA-256 of ${isCut ? 'the recorded part, ' : ''}${count(digested)} bytes ${of}\n${sha256}`;
  return [
    el('span', { title: 'content-type' }, type ?? 'no content-type'),
    packed && el('span', { title: 'content-encoding' }, encoding),
    sha256 && el('span', { class: 'digest', title }, `SHA-256${isCut ? ' of a part' : ''} `, el('span', {}, sha256)),
  ].filter(Boolean);
}
