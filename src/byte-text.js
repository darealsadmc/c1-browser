// Bytes that were written down as something else: hex and base64 in the spellings sites use, and lists of numbers.
const LINE = 60; // Letters of a line of base64: 64 in certificates, 76 in mails
const FEWEST = 8; // Numbers in a row before they can be bytes
const RUN = /[\w+/-]{16,}={0,2}/g;

// One spelling: sites also use the one for addresses, and leave out the "=" at the end.
export const plainBase64 = (text) => text.replaceAll('-', '+').replaceAll('_', '/').replace(/=+$/, '');
export function fromBase64(text) {
  try {
    return Uint8Array.from(atob(plainBase64(text)), (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

const HEX = [
  /^(?:0x)?(?:[\da-f]{2}){6,}$/i, // 68656c6c, 0x68656c6c
  /^(?:(?:0x|\\x)[\da-f]{1,2}[\s,;]*){6,}$/i, // 0x68, 0x65  \x68\x65
  /^[\da-f]{2}(?:[\s:-][\da-f]{2}){7,}$/i, // 68 65  68:65
];
function fromHex(text) {
  const isWhole = HEX[0].test(text);
  const digits = isWhole ? text.replace(/^0x/i, '').match(/../g) : text.replace(/0x|\\x/gi, ' ').match(/[\da-f]+/gi);
  return Uint8Array.from(digits, (pair) => parseInt(pair, 16));
}

// Without the ends of its lines, when all but the last are equally long.
function withoutLines(text) {
  if (!/[\r\n]/.test(text)) return text;
  const lines = text.trimEnd().split(/\r?\n/);
  const [{ length }] = lines;
  const isEven = lines.every((l, n) => l.length === length || (n === lines.length - 1 && l.length < length));
  return lines.length === 1 || (isEven && length >= LINE) ? lines.join('') : text;
}

/** The bytes that a whole text stands for: { how, bytes }, or nothing. */
export function bytesIn(text) {
  if (HEX.some((form) => form.test(text))) return { how: 'hex', bytes: fromHex(text) };
  if (/^-?\d{1,3}(?:,\s?-?\d{1,3}){7,}$/.test(text)) {
    const bytes = bytesOfNumbers(text.split(',').map(Number));
    return bytes && { how: 'bytes', bytes };
  }
  const line = withoutLines(text);
  if (!/^[\w+/-]{12,}={0,2}$/.test(line)) return undefined;
  const bytes = fromBase64(line);
  return bytes && { how: 'base64', bytes };
}

const SHORT_RUN = /^[\w+/-]{4,}={0,2}$/;
/**
 * What btoa() may have been given, one letter for each byte, for whoever looks for a text in there. A list, as a text
 * can hold several. Any word is in the letters of base64, so this proves nothing and is never shown by itself. Bytes
 * with control characters are left out: of random ones 1 of 5 stays when there are 6, and hardly any when there are 32.
 */
export function lettersIn(text) {
  const runs = SHORT_RUN.test(text) ? [text] : cutAtRuns(text).flatMap(({ run }) => run ?? []);
  return runs.flatMap((run) => {
    const bytes = fromBase64(run);
    const letters = bytes ? String.fromCharCode(...bytes) : '';
    return /^[\t\n\r\x20-\x7e\xa0-\xff]+$/.test(letters) ? [letters] : [];
  });
}

/** The bytes of a list of numbers, or of an object with the keys 0, 1, 2... as JSON writes a typed array. */
export function bytesOfNumbers(value) {
  let list = value;
  if (!Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length < FEWEST || keys[0] !== '0' || keys.at(-1) !== String(keys.length - 1)) return undefined;
    list = Object.values(value);
  }
  if (list.length < FEWEST || !list.every((n) => Number.isInteger(n) && n >= -128 && n <= 255)) return undefined;
  return Uint8Array.from(list, (n) => n & 255);
}

/** A text cut at the long pieces in it that can stand for bytes: [text, { run }, text, ...]. */
export function cutAtRuns(text) {
  const out = [];
  let end = 0;
  for (const { 0: run, index } of text.matchAll(RUN)) {
    out.push(text.slice(end, index), { run });
    end = index + run.length;
  }
  return end ? [...out, text.slice(end)] : [];
}
