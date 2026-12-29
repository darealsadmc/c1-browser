// Requests as commands, bytes as a dump. Only text comes out of here. How cmd and PowerShell want it is in
// copy-windows.js. A page chose the address, the method, the headers and the body, so nothing of them may leave its
// quotes, and none may hold a character that a terminal acts on when it is pasted.

/* eslint-disable no-control-regex */
// Characters that end a paste or a line, start a completion, or are not seen and can show a text in another order.
const ACTS = /[\0-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const each = new RegExp(ACTS, 'g');
// Bytes as \x00\xff. Written as bytes itself, because a body can have twenty million of them.
function numbers(bytes) {
  const digits = new TextEncoder().encode('0123456789abcdef');
  const out = new Uint8Array(4 * bytes.length);
  let at = 0;
  for (const b of bytes) {
    out[at++] = 0x5c;
    out[at++] = 0x78;
    out[at++] = digits[b >> 4];
    out[at++] = digits[b & 15];
  }
  return new TextDecoder().decode(out);
}
const bytesOf = (text) => numbers(new TextEncoder().encode(text));
const known = new Map(); // Sign -> its bytes. A long body has the same few signs a million times
const signOf = (c) => known.get(c) ?? known.set(c, bytesOf(c)).get(c);
// In $'...' the quote and the ! are written as numbers, because the history of bash looks for a ! and does not know
// that a quote behind a \ ends nothing.
const quoted = (s) => (ACTS.test(s) ? `$'${s.replaceAll('\\', '\\\\').replaceAll(/['!]/g, signOf).replaceAll(each, signOf)}'` : `'${s.replaceAll("'", `'\\''`)}'`); // prettier-ignore
/** A value as JSON in which no character is left that a terminal acts on. */
export const plainJson = (value, space) => JSON.stringify(value, null, space).replaceAll(/[\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`); // prettier-ignore

// Set by the program that sends them.
const LEFT_OUT = /^(:|content-length$|connection$|host$|accept-encoding$)/i;
// A name with other characters is no header. One that begins with @ would make curl send a file of this computer.
const TOKEN = /^[\w!#$%&'*+.^`|~-]+$/;
const kept = (headers) => (headers ?? []).filter(([k]) => TOKEN.test(k) && !LEFT_OUT.test(k));
/** The headers in the words of curl: `Name;` is one without a value, `Name:` keeps curl from adding its own. */
export function curlHeaders({ sentHeaders, upload } = {}) {
  const headers = kept(sentHeaders).map(([k, v]) => (v === '' ? `${k};` : `${k}: ${v}`));
  if (upload && sentHeaders && !sentHeaders.some(([k]) => /^content-type$/i.test(k))) headers.push('Content-Type:');
  return headers;
}

const isAscii = (text) => new Blob([text]).size === text.length;
const LONGEST = 8000; // Letters of a body that is an argument. Windows takes 32,767 for a whole command
/**
 * For bash. upload: { text } or { hex }, all of it. Every function here gives nothing for a body that is marked as cut,
 * because it would be another request.
 */
export function asCurl({ method, url }, details = {}) {
  const { upload } = details;
  if (upload?.cut) return undefined;
  // Without --globoff a `{a,b}` or `[1-3]` in the address stands for several addresses.
  const parts = [
    `curl --globoff ${quoted(url)}`,
    method !== 'GET' && (method === 'HEAD' ? '--head' : `-X ${quoted(method)}`),
    ...curlHeaders(details).map((h) => `-H ${quoted(h)}`),
    '--compressed',
  ];
  // A shell cannot hold a zero byte in an argument.
  const isText = upload?.text !== undefined && !upload.text.includes('\0');
  // Windows changes other letters in an argument to those of its own alphabet, a pipe leaves them.
  const isShort = isText && upload.text.length <= LONGEST && isAscii(upload.text);
  if (upload) parts.push(isShort ? `--data-raw ${quoted(upload.text)}` : '--data-binary @-');
  const curl = parts.filter(Boolean).join(' \\\n  ');
  if (!upload || isShort) return curl;
  if (isText) return `printf %s ${quoted(upload.text)} | ${curl}`;
  const all = upload.text === undefined ? numbers(Uint8Array.fromHex(upload.hex)) : bytesOf(upload.text);
  return `printf '${all}' | ${curl}`;
}
export function asFetch({ method, url }, { sentHeaders, upload } = {}) {
  if (upload?.cut) return undefined;
  const body = upload && (upload.text === undefined ? `Uint8Array.fromHex(${JSON.stringify(upload.hex)})` : plainJson(upload.text)); // prettier-ignore
  const lines = [
    `method: ${plainJson(method)}`,
    // Pairs, because two headers can have the same name.
    `headers: ${plainJson(kept(sentHeaders), 2).replaceAll('\n', '\n  ')}`,
    ...(body ? [`body: ${body}`] : []),
    "credentials: 'include'",
  ];
  return `await fetch(${plainJson(url)}, {\n${lines.map((l) => `  ${l},\n`).join('')}});`;
}

// 00000010  7f 45 4c 46 02 01 01 00  00 00 00 00 00 00 00 00  |.ELF............|
export function dump(hex) {
  const bytes = hex.match(/../g) ?? [];
  const lines = [];
  for (let at = 0; at < bytes.length; at += 16) {
    const row = bytes.slice(at, at + 16);
    const chars = row.map((b) => (b >= '20' && b < '7f' ? String.fromCharCode(parseInt(b, 16)) : '.')).join('');
    lines.push(
      `${at.toString(16).padStart(8, '0')}  ${row.slice(0, 8).join(' ').padEnd(23)}  ${row.slice(8).join(' ').padEnd(23)}  |${chars}|`,
    );
  }
  return lines.join('\n');
}
