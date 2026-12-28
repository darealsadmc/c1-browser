// What a call between JavaScript and WASM carried, as fields to compare values with. WASM only gets numbers, so a text
// is in its memory, and of that the recorder keeps the first bytes at a place it had to guess. See "WASM" in
// docs/RECORDING.md.
import { spelled } from './sent.js';
import { leaves } from './unwrap.js';

const HEAD = 12; // Texts are looked up by this many characters.
const LEAST = 16; // A shorter beginning says nothing.
const VARIED = 6; // Nor does one of a few different characters, such as the zeros of an empty picture.

// The sidebar runs this too, and its Buffer cannot read hex.
const fromHex = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));

// The bytes of a text in UTF-16, which is how JavaScript and some modules keep it.
function wideText(bytes) {
  const even = bytes.subarray(0, bytes.length & ~1);
  if (even.length < 8 || !even.every((b, i) => (i % 2 ? b === 0 : b > 8))) return undefined;
  return new TextDecoder('utf-16le').decode(even);
}

// { text, kept, size }: what was in memory, how many bytes of it were kept, and how many there were.
export function memoryText({ text, hex, size }) {
  const bytes = text === undefined ? fromHex(hex) : new TextEncoder().encode(text);
  const kept = Math.min(bytes.length, size);
  if (text !== undefined) return { text, kept, size };
  // Three bytes are four letters of base64, so whole threes give the beginning of what all bytes would give.
  const whole = kept < size ? bytes.subarray(0, kept - (kept % 3)) : bytes;
  return { text: wideText(bytes) ?? spelled(whole), kept, size };
}

const numbersOf = (texts, where) =>
  texts.map((text, i) => ({ at: `${where} ${i + 1}`, text: text.replace(/n$/, ''), number: true }));

// What went into the module is "given", what came out of it "handed out".
export function wasmFields(item) {
  if (!item.args || item.world) return [];
  const into = item.how === 'called into';
  const [first, second] = into ? ['given', 'handed out'] : ['handed out', 'given'];
  const fields = numbersOf(item.args, `${first}, argument`);
  if (item.value !== undefined) fields.push(...numbersOf(item.value.split(', '), `${second}, result`));
  if (item.memory) {
    const { text, kept, size } = memoryText(item.memory);
    const at = `${first}, memory at argument ${item.memory.argument}`;
    // Only the beginning is there, so it cannot be opened, and what fits is not all there was.
    if (kept < size) fields.push({ at, text, memory: true, recorded: `${kept} of ${size} bytes` });
    else fields.push(...leaves(text).map((leaf) => ({ ...leaf, at: `${at} ${leaf.at}`.trim(), memory: true })));
  }
  return fields;
}

// An address in memory can have any value up to 32 bits, so such a number is never more than probable.
export const mayBeAddress = (text) => /^-?\d+$/.test(text) && Math.abs(Number(text)) <= 0xffffffff;

// Long texts by how they begin. Memory is short and there are thousands of calls, so looking up each place in it is
// much quicker than looking for each text.
export class Beginnings {
  #byHead = new Map();
  add(text) {
    const head = text.slice(0, HEAD);
    const same = this.#byHead.get(head);
    if (same) same.push(text);
    else this.#byHead.set(head, [text]);
  }
  // Each is { text, whole }; not whole when `memory` ends in the middle of the text.
  *in({ text: memory, recorded }) {
    for (let at = 0; at + HEAD <= memory.length; at++) {
      for (const text of this.#byHead.get(memory.slice(at, at + HEAD)) ?? []) {
        const there = memory.slice(at, at + text.length);
        if (there.length === text.length) {
          if (there === text) yield { text, whole: true };
        } else if (recorded && there.length >= LEAST && text.startsWith(there) && new Set(there).size >= VARIED) {
          yield { text, whole: false };
        }
      }
    }
  }
}
