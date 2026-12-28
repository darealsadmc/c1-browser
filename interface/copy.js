// Requests as commands, bytes as a dump. Only text comes out of here.
const quoted = s => `'${s.replaceAll("'", `'\\''`)}'`;
// Set by the program that sends them.
const LEFT_OUT = /^(:|content-length$|connection$|host$|accept-encoding$)/i;
const kept = headers => (headers ?? []).filter(([k]) => !LEFT_OUT.test(k));

export function asCurl({ method, url }, { sentHeaders, upload } = {}) {
  const parts = [`curl ${quoted(url)}`, method !== 'GET' && `-X ${method}`, ...kept(sentHeaders).map(([k, v]) => `-H ${quoted(`${k}: ${v}`)}`), '--compressed'];
  if (upload?.text !== undefined) parts.push(`--data-raw ${quoted(upload.text)}`);
  else if (upload) parts.push('--data-binary @-');
  const curl = parts.filter(Boolean).join(' \\\n  ');
  return upload && upload.text === undefined ? `printf '${upload.hex.replaceAll(/../g, '\\x$&')}' | ${curl}` : curl;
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
