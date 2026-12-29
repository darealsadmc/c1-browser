// Requests as commands, bytes as a dump. Only text comes out of here.
const quoted = s => `'${s.replaceAll("'", `'\\''`)}'`;
// Set by the program that sends them.
const LEFT_OUT = /^(:|content-length$|connection$|host$|accept-encoding$)/i;
// A name with other characters is no header. One that begins with @ would make curl send a file of this computer.
const TOKEN = /^[\w!#$%&'*+.^`|~-]+$/;
const kept = headers => (headers ?? []).filter(([k]) => TOKEN.test(k) && !LEFT_OUT.test(k));

export function asCurl({ method, url }, { sentHeaders, upload } = {}) {
  const headers = kept(sentHeaders).map(([k, v]) => (v === '' ? `${k};` : `${k}: ${v}`));
  // curl would name a type of its own.
  if (upload && sentHeaders && !sentHeaders.some(([k]) => /^content-type$/i.test(k))) headers.push('Content-Type:');
  // A page chooses the method itself, and `|` is allowed in it.
  // Without --globoff a `{a,b}` or `[1-3]` in the address stands for several addresses.
  const parts = [`curl --globoff ${quoted(url)}`, method !== 'GET' && (method === 'HEAD' ? '--head' : `-X ${quoted(method)}`), ...headers.map(h => `-H ${quoted(h)}`), '--compressed'];
  // A shell cannot hold a zero byte in an argument.
  const isText = upload?.text !== undefined && !upload.text.includes('\0');
  if (upload) parts.push(isText ? `--data-raw ${quoted(upload.text)}` : '--data-binary @-');
  const curl = parts.filter(Boolean).join(' \\\n  ');
  if (!upload || isText) return curl;
  const hex = upload.hex ?? new TextEncoder().encode(upload.text).toHex();
  return `printf '${hex.replaceAll(/../g, '\\x$&')}' | ${curl}`;
}
export function asFetch({ method, url }, { sentHeaders, upload } = {}) {
  const body = upload && (upload.text === undefined ? `Uint8Array.fromHex(${JSON.stringify(upload.hex)})` : JSON.stringify(upload.text));
  return `await fetch(${JSON.stringify(url)}, {\n  method: ${JSON.stringify(method)},\n  headers: ${JSON.stringify(Object.fromEntries(kept(sentHeaders)), null, 2).replaceAll('\n', '\n  ')},${body ? `\n  body: ${body},` : ''}\n  credentials: 'include',\n});`;
}

// 00000010  7f 45 4c 46 02 01 01 00  00 00 00 00 00 00 00 00  |.ELF............|
export function dump(hex) {
  const bytes = hex.match(/../g) ?? [];
  const lines = [];
  for (let at = 0; at < bytes.length; at += 16) {
    const row = bytes.slice(at, at + 16);
    const chars = row.map(b => (b >= '20' && b < '7f' ? String.fromCharCode(parseInt(b, 16)) : '.')).join('');
    lines.push(`${at.toString(16).padStart(8, '0')}  ${row.slice(0, 8).join(' ').padEnd(23)}  ${row.slice(8).join(' ').padEnd(23)}  |${chars}|`);
  }
  return lines.join('\n');
}
