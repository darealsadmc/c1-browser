// Programs for Ghidra: which bytes are a program, and what C1 knows about a WebAssembly module as marks that
// src/ghidra/C1Marks.java puts into Ghidra.
//
// Ghidra cannot read WebAssembly by itself. The extension ghidra-wasm-plugin does (WasmLoader.java, 2.4.0): the first
// memory begins at 0, and the whole file stands at CODE, so a function is at CODE and its byte in the file. It takes
// version 1 of a module only, and only the first memory.
import { createHash } from 'node:crypto';
import { signatureOf } from './wasm-names.js';

const CODE = 0x80000000;
const LONGEST = 400; // Letters of one text from the page

const startsWith = (bytes, ...first) => first.every((b, n) => bytes[n] === b);
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));

/** What kind of program the bytes are, by how they begin, or null. */
export function programKind(bytes) {
  const { length } = bytes;
  if (length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  if (startsWith(bytes, 0, ...ascii('asm'))) return view.getUint32(4, true) === 1 ? 'WebAssembly' : null;
  if (startsWith(bytes, 0x7f, ...ascii('ELF'))) return 'ELF';
  if (startsWith(bytes, ...ascii('dex\n'))) return 'DEX';
  if (startsWith(bytes, ...ascii('MZ'))) {
    // Any text can begin with MZ. A program for Windows says where its real head is.
    const at = length >= 64 ? view.getUint32(60, true) : length;
    return at + 4 <= length && view.getUint32(at, false) === 0x50450000 ? 'PE' : null;
  }
  const magic = view.getUint32(0, false);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return 'Mach-O';
  // Java and Mach-O for several processors begin alike. What follows is a version from 45 on, or a small count.
  if (magic === 0xcafebabe) return view.getUint32(4, false) < 45 ? 'Mach-O' : 'Java';
  return null;
}
/** Files that can hold programs, which are not opened here. */
export const isArchive = (bytes) => startsWith(bytes, 0x50, 0x4b, 3, 4);

// Ghidra does what stands in {@...} of a comment when somebody clicks it, so a page must not be able to write one.
export const harmless = (text) => {
  const plain = String(text)
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replaceAll('{@', '{ @');
  return plain.length > LONGEST ? `${plain.slice(0, LONGEST)}...` : plain;
};
const escaped = (text) => text.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\t', '\\t');
const labelOf = (name) => `c1_${name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`;

function algorithmText(a) {
  const lines = [`${a.name}, ${a.sure}. Signs: ${a.found.join(', ')}`];
  if (a.missing?.length) lines.push(`not found: ${a.missing.join(', ')}`);
  for (const c of a.changed) lines.push(`changed: ${typeof c === 'string' ? c : JSON.stringify(c)}`);
  if (a.notCompared?.length) lines.push(`not compared: ${a.notCompared.join(', ')}`);
  return lines.map(harmless).join('\n');
}

/**
 * What is known about a module (Module of src/wasm-verbs.js) as { marks: [{ kind, address, text }], notes }. Kinds:
 * function and comment are comments, label and bookmark what they say.
 */
export function marksOf(x) {
  const { m, known } = x;
  const marks = [];
  const notes = [];
  const add = (kind, address, text) => marks.push({ kind, address, text });
  for (const f of m.functions.filter((g) => !g.import)) {
    const about = known.algorithms.filter((a) => a.function === f.index);
    const head = `C1: function ${f.index}, ${harmless(x.nameOf(f.index))} ${signatureOf(f)}`;
    const tables = known.tables
      .filter((t) => t.functions.includes(f.index))
      .map((t) => `uses the ${t.name}, ${t.sure}`);
    add('function', CODE + f.from, [head, ...about.map(algorithmText), ...tables].join('\n'));
    for (const a of about) add('bookmark', CODE + f.from, `${a.name}, ${a.sure}`);
  }
  for (const a of known.algorithms) add('comment', CODE + a.at, `C1: a sign of ${a.name} (${a.sure})`);
  if (m.memories.length > 1) notes.push('Tables are left out: the extension only has the first of several memories');
  else {
    for (const t of known.tables) {
      add('label', t.address, labelOf(t.name));
      const changed = t.changed.length ? `, ${t.changed.length} entries are others` : '';
      add('comment', t.address, `C1: ${t.name} (${t.sure}${changed})`);
      add('bookmark', t.address, `${t.name}, ${t.sure}`);
    }
  }
  for (const l of known.libraries)
    add('bookmark', CODE + l.at, `library ${harmless(`${l.name} ${l.version ?? ''}`).trim()}`);
  if (known.unread) notes.push(`${known.unread} functions have no readable form, so fewer constants were looked for`);
  return { marks, notes };
}

/** The marks as the text that C1Marks.java reads: a head with the digest of the module, then one mark a line. */
export function marksText(bytes, marks) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  const lines = marks.map(({ kind, address, text }) => `${kind}\t${address.toString(16)}\t${escaped(text)}`);
  return `${[`c1-marks 1\t${digest}`, ...lines].join('\n')}\n`;
}
