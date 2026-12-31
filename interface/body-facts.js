// What stands above a body: its type and packing as the headers say them, and the SHA-256 of its bytes.
import { fileIn } from './body-forms.js';
import { count, el } from './format.js';
import { isReally } from './small-pictures.js';

const valueOf = (headers, name) => headers?.find(([key]) => key.toLowerCase() === name)?.[1];

/**
 * { type, encoding, file, sha256, digested, isCut, missing } of one half of a request. The digest is one of `digested`
 * bytes,
 * `file` is what fileIn() of src/body-forms.js says of them.
 */
export function bodyFacts(item, isSent, bytes, digest) {
  const headers = isSent ? item.sentHeaders : item.headers;
  const facts = { type: valueOf(headers, 'content-type'), encoding: valueOf(headers, 'content-encoding') };
  const lost = isSent ? { isCut: !!item.sentCut } : { isCut: !!item.cut, missing: item.missing };
  return factsOf({ ...facts, ...lost }, bytes, digest);
}
/** The same for bytes of which somebody else knows { type, encoding, isCut, missing }. */
export async function factsOf(facts, bytes, digest) {
  const sha256 = globalThis.crypto?.subtle && (await digest(bytes));
  return { ...facts, file: fileIn(bytes, facts.type), sha256, digested: bytes.length };
}

/** What the recording does not have of a body, in words. `missing`: bytes, where their number is known. */
export const notRecorded = (missing) => (missing ? `${count(missing)} B not recorded` : 'part not recorded');

// The format that the bytes have, the size of a picture, and what stands behind its end.
function fileFacts(file) {
  if (!file) return [];
  const { says, width, height, frames, after } = file;
  return [
    (says || file.format) && el('span', { class: says && 'bad', title: 'Format by the bytes' }, `${says ? '≠ ' : ''}${isReally(file)}`), // prettier-ignore
    width && el('span', {}, `${width} × ${height}`),
    frames && el('span', {}, `the first of ${count(frames)} frames`),
    after && el('span', { class: 'bad', title: 'Bytes behind the end of the picture' }, `+${count(after)} B`),
  ];
}

export function factsLine({ type, encoding, file, sha256, digested, isCut, missing }, isSent) {
  const packed = encoding && encoding !== 'identity';
  const of = isSent ? 'as they were sent' : packed ? `after ${encoding}` : 'as they came';
  const title = `SHA-256 of ${isCut ? 'the recorded part, ' : ''}${count(digested)} bytes ${of}\n${sha256}`;
  return [
    el('span', { title: 'content-type' }, type ?? 'no content-type'),
    ...fileFacts(file),
    isCut && el('span', { class: 'bad' }, notRecorded(missing)),
    packed && el('span', { title: 'content-encoding' }, encoding),
    sha256 && el('span', { class: 'digest', title }, `SHA-256${isCut ? ' of a part' : ''} `, el('span', {}, sha256)),
  ].filter(Boolean);
}
