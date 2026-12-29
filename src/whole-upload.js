// All that a request sent, to be sent again. Never a part of it without a word.

const declared = (item) => Number(item.sentHeaders?.find(([name]) => /^content-length$/i.test(name))?.[1]);

// The same bytes come out again, a byte order mark too.
function textOf(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * { upload: { text } or { hex } }, {} when it sent nothing, or { missing: the number of bytes that were not kept, or
 * undefined when nobody knows it, isCut: true }.
 */
export function wholeUpload(session, item) {
  const bytes = session.bodies.get(item.id)?.upload ?? new Uint8Array();
  const all = Math.max(declared(item) || 0, item.sent ?? 0);
  const missing = all - bytes.length;
  if (item.sentCut || missing > 0) return { isCut: true, missing: missing > 0 ? missing : undefined };
  if (!bytes.length) return {};
  const text = textOf(bytes);
  return { upload: text === undefined ? { hex: new Uint8Array(bytes).toHex() } : { text } };
}
