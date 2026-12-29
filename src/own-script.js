// Puts another text in the place of one script of a saved session, so that a replay runs that one. A replay answers
// every request from the store, so a script with an address and a script inside a page only need another stored body.
import { createHash } from 'node:crypto';
import { readable } from './readable.js';
import { isFunction, parse, walk } from './scopes.js';

const DIGESTS = ['sha256', 'sha384', 'sha512'];
const isSame = (a, b) => a.replace(/^\uFEFF/, '') === b.replace(/^\uFEFF/, '');
const headersOf = (row) => JSON.parse(row.resp_headers ?? '{}');
const typeOf = (row) => Object.entries(headersOf(row)).find(([k]) => /^content-type$/i.test(k))?.[1] ?? '';
const charsetOf = (row) => /charset\s*=\s*["']?([\w-]+)/i.exec(typeOf(row))?.[1] ?? 'utf-8';
function decoded(bytes, charset) {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Throws when this text cannot be a script at all, with the line and column. */
export function checkSyntax(text) {
  try {
    parse(text);
  } catch (e) {
    throw new Error(`The code is not a script that can be parsed: ${e.message}`, { cause: e });
  }
}

/**
 * Changes the copy of a session in `room`. `row` is the script as the session keeps it: { url, kind, hash }.
 * Gives { text: as it will run, where: 'address' or 'page', times, digests }: how many digests of it were renewed.
 */
export function putInPlace(room, instance, row, text) {
  const old = room.get(row.hash).toString();
  const rows = room.all('SELECT * FROM requests WHERE instance=? AND resp_body IS NOT NULL ORDER BY id', instance);
  const change = (request, body, headers) =>
    room.update('requests', request.id, {
      resp_body: room.put(body),
      ...(headers && { resp_headers: JSON.stringify(headers) }),
    });
  const address = row.url.replace(/#.*$/, '');
  const mine = rows.filter((r) => r.url.replace(/#.*$/, '') === address);
  const files = mine.filter((r) => isSame(decoded(room.get(r.resp_body), charsetOf(r)), old));
  if (files.length) {
    const bytes = Buffer.from(text);
    const before = room.get(files[0].resp_body);
    for (const file of files) {
      const kind = typeOf(file).split(';')[0].trim() || 'text/javascript';
      const others = Object.entries(headersOf(file)).filter(([k]) => !/^content-type$/i.test(k));
      change(file, bytes, { ...Object.fromEntries(others), 'content-type': `${kind}; charset=utf-8` });
    }
    return { text, where: 'address', times: files.length, digests: newDigests(room, instance, before, bytes) };
  }
  // Inside a page the parser ends a script at the first </script, wherever it stands, and <!-- begins another mode.
  const inside = text.replace(/<(?=\/script|!--)/gi, (_, at) => (inText(text, at) ? '\\x3c' : '<'));
  if (/<\/script|<!--/i.test(inside))
    throw new Error('The code has </script or <!-- outside of a text, which cannot stand inside a page');
  let times = 0;
  for (const page of mine) {
    const bytes = room.get(page.resp_body);
    const found = inPage(page, bytes, old, inside);
    if (!found) continue;
    times += found.times;
    change(page, found.bytes);
  }
  if (!times) throw new Error(notHere(row));
  return {
    text: inside,
    where: 'page',
    times,
    digests: newDigests(room, instance, Buffer.from(old), Buffer.from(inside)),
  };
}
function notHere({ kind }) {
  if (kind === 'eval' || kind === 'blob' || kind === 'data') {
    return `This script was made while the page ran (${kind}), so no request holds it. A replay can only put other code where a request or a page had it`;
  }
  return 'No stored answer holds exactly this script: it may be part of a page in another encoding, or come from a cache';
}

// Whether this place is inside of a text, where the character can be written as \x3c.
function inText(text, at) {
  const all = [...walk(parse(text))].filter((node) => at >= node.start && at < node.end);
  if (all.some((node) => node.type === 'TaggedTemplateExpression' && at >= node.quasi.start)) return false;
  const last = all.at(-1);
  return (
    last?.type === 'TemplateElement' || (last?.type === 'Literal' && (typeof last.value === 'string' || !!last.regex))
  );
}

const isAscii = (text) => [...text].every((c) => c < '\x80');
const isUnicode = (row, page) =>
  /utf-?8/i.test(/charset\s*=\s*["']?([\w-]+)/i.exec(`${typeOf(row)} ${page}`)?.[1] ?? '');
// Every byte stands for itself here. The parser of a page makes one character of each line break.
function inPage(row, bytes, old, text) {
  const page = bytes.toString('latin1').replace(/\r\n?/g, '\n');
  const utf8 = isUnicode(row, page);
  const parts = page.split(Buffer.from(old, utf8 ? 'utf8' : 'latin1').toString('latin1'));
  if (parts.length < 2) return null;
  if (!utf8 && !isAscii(text)) {
    throw new Error(
      'The page is not in UTF-8, so the code can only have ASCII characters. Write the others as \\u....',
    );
  }
  return { times: parts.length - 1, bytes: Buffer.from(parts.join(Buffer.from(text).toString('latin1')), 'latin1') };
}

// The page can name the digest of a script: `integrity` of the element, or script-src of its policy. The new text gets
// its own there, otherwise the browser would not run it.
function newDigests(room, instance, before, after) {
  const pairs = DIGESTS.flatMap((name) => {
    const [a, b] = [before, after].map((x) => createHash(name).update(x).digest('base64'));
    const url = (x) => x.replaceAll('+', '-').replaceAll('/', '_');
    return [[`${name}-${a}`, `${name}-${b}`], [`${name}-${url(a)}`, `${name}-${url(b)}`]]; // prettier-ignore
  });
  let times = 0;
  const renew = (text) =>
    pairs.reduce((now, [a, b]) => {
      const parts = now.split(a);
      times += parts.length - 1;
      return parts.join(b);
    }, text);
  for (const r of room.all('SELECT * FROM requests WHERE instance=? ORDER BY id', instance)) {
    const headers = renew(r.resp_headers ?? '');
    if (headers !== (r.resp_headers ?? '')) room.update('requests', r.id, { resp_headers: headers });
    if (!r.resp_body || !/^(Document|Script|Fetch|XHR)$/.test(r.type)) continue;
    const body = room.get(r.resp_body).toString('latin1'); // Digests are ASCII, and every byte stays what it was
    const now = renew(body);
    if (now !== body) room.update('requests', r.id, { resp_body: room.put(Buffer.from(now, 'latin1')) });
  }
  return times;
}

/** The same script printed anew, without any clean-up: what differs then comes from its text or places in it. */
export async function printedAnew(code) {
  const { code: text, readable: isPrinted, framed } = await readable(code);
  return isPrinted && !framed && text !== code ? text : otherSpacing(code);
}

/**
 * The same script with a line break at the beginning of every function. It does the same, unless something reads the
 * text of a function or the line of an error.
 */
export function otherSpacing(text) {
  const places = [];
  for (const node of walk(parse(text)))
    if (isFunction(node) && node.body.type === 'BlockStatement') places.push(node.body.start + 1);
  const parts = [...new Set(places)].sort((a, b) => a - b);
  let from = 0;
  const out = parts.map((at) => {
    const part = text.slice(from, at);
    from = at;
    return `${part}\n`;
  });
  return out.join('') + text.slice(from);
}
