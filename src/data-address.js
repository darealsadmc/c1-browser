// A file that is written into its own address: `data:image/png;base64,…`.
const HEAD = /^data:([^,]{0,200}),/i;
const letters = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));

function fromBase64(text) {
  const plain = text
    .replace(/[^\w+/-]/g, '')
    .replaceAll('-', '+')
    .replaceAll('_', '/');
  // Where the recording cut it, up to three letters are left that make no byte.
  return letters(atob(plain.slice(0, plain.length % 4 === 1 ? -1 : undefined)));
}
function fromPercents(text) {
  const bytes = new TextEncoder().encode(text);
  const out = [];
  for (let n = 0; n < bytes.length; n++) {
    const code = bytes[n] === 0x25 ? /^[\da-f]{2}$/i.exec(String.fromCharCode(bytes[n + 1], bytes[n + 2])) : null;
    out.push(code ? parseInt(code[0], 16) : bytes[n]);
    if (code) n += 2;
  }
  return Uint8Array.from(out);
}

/** { type, bytes } of such an address, or nothing for any other text. */
export function readDataAddress(text) {
  const head = typeof text === 'string' && HEAD.exec(text);
  if (!head) return undefined;
  const isBase64 = /;\s*base64\s*$/i.test(head[1]);
  const type = head[1].replace(/;\s*base64\s*$/i, '') || 'text/plain;charset=US-ASCII';
  const rest = text.slice(head[0].length);
  return { type, bytes: isBase64 ? fromBase64(decodeURIComponentOr(rest)) : fromPercents(rest) };
}
function decodeURIComponentOr(text) {
  try {
    return text.includes('%') ? decodeURIComponent(text) : text;
  } catch {
    return text;
  }
}
