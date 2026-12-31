// The worker's part of a file that is shown as what it is: what its own bytes say, read without drawing or playing it.
import { fileIn } from './body-forms.js';
import { cutOf } from './cut-values.js';
import { readDataAddress } from './data-address.js';
import { whyNotDrawn } from './file-kind.js';
import { fontOf } from './font-tables.js';
import { lengthOfSound } from './sound-length.js';
import { waveOf } from './wave.js';
import { wasmSections } from './wasm-sections.js';

const PARTS = 600; // Stretches of a sound in its outline
const SMALL = 32; // Pixels of a picture in a row, for a screen with two for each
const UNPACKED = 16e6; // Pixels of a picture that is only wanted small

/** What the forms of a file need besides its bytes: { font }, { wave }, { sound } or { sections }. */
export async function partsOf(as, { format }, bytes) {
  if (as === 'Font') return { font: await fontOf(bytes, format) };
  if (as === 'Sections') return { sections: wasmSections(bytes) };
  if (as !== 'Sound') return {};
  return format === 'WAV' ? { wave: waveOf(bytes, PARTS) } : { sound: lengthOfSound(format, bytes) };
}

/**
 * What a row says of a file: { format, says, isOther, isText, picture }, or nothing when its bytes say nothing.
 * `large`: the
 * size of a picture that is not unpacked for a row. */
export async function smallOf(bytes, type) {
  const file = fileIn(bytes, type);
  if (!file) return null;
  const { kind, format, says, isOther, isText, width, height } = file;
  const facts = { format, says, isOther, isText };
  if (kind !== 'image') return facts;
  if (whyNotDrawn(file, UNPACKED)) return { ...facts, ...(width && { large: { width, height, most: UNPACKED } }) };
  const scale = Math.min(1, SMALL / Math.max(width, height));
  const [resizeWidth, resizeHeight] = [width, height].map((n) => Math.max(1, Math.round(n * scale)));
  const more = { resizeWidth, resizeHeight, resizeQuality: 'medium' };
  try {
    return { ...facts, picture: await createImageBitmap(new Blob([bytes], { type: file.type }), more) };
  } catch {
    return facts; // Cut, or wrong inside
  }
}

/** The file that a call got or gave: { type, bytes, isCut } of a data: address, or of bytes that begin like a file. */
export function fileOfCall(raw) {
  if (!raw) return undefined;
  const isCut = !!cutOf(raw.kind);
  for (const value of [raw.value, ...(raw.args ?? [])]) {
    const found = readDataAddress(value);
    if (found) return { ...found, isCut };
    if (ArrayBuffer.isView(value) && fileIn(value)?.format) return { type: undefined, bytes: value, isCut };
  }
  return undefined;
}
