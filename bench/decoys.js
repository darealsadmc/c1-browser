// Scripts with a loop beside the real work that picks code by numbers from memory, so it is easily taken for the
// dispatcher of a VM. Each takes a list of numbers. `vm`: what the script hides, if C1 can read it.
const list = (i) => `[${i}]`;

// The instructions of the real program are functions that call the next one, so there is no loop and no list to find.
const LINKED = `
function build(words) {
  let next = (r) => r;
  for (let n = words.length - 1; n >= 0; n--) {
    const [kind, value] = words[n], then = next;
    next = kind === 'xor' ? (r, d) => then((r ^ value ^ d[n % d.length]) >>> 0, d)
      : kind === 'mul' ? (r, d) => then(Math.imul(r, value) >>> 0, d)
      : kind === 'add' ? (r, d) => then((r + value) >>> 0, d)
      : (r, d) => then(((r << value) | (r >>> (32 - value))) >>> 0, d);
  }
  return next;
}`;
// Unpacks a text by the kind of each piece: a run of one letter, plain letters, or a copy of earlier ones.
const UNPACK = `
function unpack(D) {
  let out = '', p = 0;
  while (p < D.length) {
    switch (D[p++]) {
      case 0: { const n = D[p++]; for (let k = 0; k < n; k++) out += String.fromCharCode(D[p++]); break; }
      case 1: { const n = D[p++], c = D[p++]; out += String.fromCharCode(c).repeat(n); break; }
      case 2: { const back = D[p++], n = D[p++]; out += out.substr(out.length - back, n); break; }
      case 3: out += ';'; break;
      case 4: out += ' '; break;
    }
  }
  return out;
}`;
const pack = (text) => {
  const out = [];
  for (const part of text.split(/([; ])/)) {
    if (part === ';') out.push(3);
    else if (part === ' ') out.push(4);
    else if (/^(.)\1+$/.test(part)) out.push(1, part.length, part.charCodeAt(0));
    else if (part) out.push(0, part.length, ...[...part].map((c) => c.charCodeAt(0)));
  }
  return out;
};
const WORDS = 'xor 1779033703;mul 16777619;rol 13;add 3144134277;xor 1013904242;mul 2246822519;rol 7;add 2773480762';
const program = Array.from({ length: 5 }, () => WORDS).join(';');

// The usual way from a text to bytes. Each letter is a number that picks code, and the text looks like a program.
const ENCODE = `
function bytes(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00) c = 0x10000 + ((c - 0xd800) << 10) + (text.charCodeAt(++i) - 0xdc00);
    if (c < 128) out.push(c);
    else if (c < 2048) out.push((c >> 6) | 192, (c & 63) | 128);
    else if (c < 65536) out.push((c >> 12) | 224, ((c >> 6) & 63) | 128, (c & 63) | 128);
    else out.push((c >> 18) | 240, ((c >> 12) & 63) | 128, ((c >> 6) & 63) | 128, (c & 63) | 128);
  }
  return out;
}`;
const encoding = (texts, i) => `${ENCODE}
let sum = 0;
for (const text of ${JSON.stringify(texts)}) for (const b of bytes(text)) sum = (sum * 31 + b) | 0;
sum + ${list(i)}.length`;

export const decoys = {
  encoder: (i) =>
    encoding(['navigator', 'userAgent', 'plugins 12', '\u00e4 and \u00f6', 'width=1920', 'height=1080'], i),
  emoji: (i) => encoding(['a \u{1f600} face', 'screen.width', '\u4e2d and \u{1f680}', 'timezone', 'language de'], i),

  // The loop unpacks the program, and the program is then run without any loop.
  unpacker: (i) => `${LINKED}${UNPACK}
const text = unpack([${pack(program)}]);
build(text.split(';').map((x) => x.split(' ')).map(([k, v]) => [k, Number(v)]))(7, ${list(i)})`,

  // The loop reads the text of the program letter by letter and picks by the kind of the letter.
  tokenizer: (i) => `${LINKED}
const T = ${JSON.stringify(program)}, words = [];
let word = '', number = 0;
for (let p = 0; p < T.length; p++) {
  const c = T.charCodeAt(p);
  switch (c === 32 ? 1 : c === 59 ? 2 : c < 58 ? 3 : 4) {
    case 1: number = 0; break;
    case 2: words.push([word, number]); word = ''; break;
    case 3: number = number * 10 + c - 48; break;
    case 4: word += T[p]; break;
  }
}
words.push([word, number]);
build(words)(7, ${list(i)})`,

  // Base64 by hand: four kinds of steps, one for each place in a group.
  base64: (i) => `${LINKED}
const B = ${JSON.stringify(Buffer.from(program).toString('base64'))};
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', where = {};
for (let n = 0; n < 64; n++) where[A[n]] = n;
let text = '', held = 0;
for (let p = 0; p < B.length && B[p] !== '='; p++) {
  const six = where[B[p]];
  switch (p & 3) {
    case 0: held = six; break;
    case 1: text += String.fromCharCode((held << 2) | (six >> 4)); held = six & 15; break;
    case 2: text += String.fromCharCode((held << 4) | (six >> 2)); held = six & 3; break;
    case 3: text += String.fromCharCode((held << 6) | six); break;
  }
}
build(text.split(';').map((x) => x.split(' ')).map(([k, v]) => [k, Number(v)]))(7, ${list(i)})`,
};
