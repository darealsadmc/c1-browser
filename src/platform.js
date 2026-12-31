// What the reading code needs from its surroundings. The C1 page inside the browser has its own file of this name
// (interface/platform.js), so recording.js, engine.js, cause.js and wire.js run in both places unchanged.
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import zlib from 'node:zlib';

export { Buffer };
export const { crc32 } = zlib;

const LIMIT = 256 << 20; // A small answer can unpack into a huge one.
const options = { maxOutputLength: LIMIT };
const UNPACK = {
  gzip: (b) => zlib.gunzipSync(b, options),
  'x-gzip': (b) => zlib.gunzipSync(b, options),
  br: (b) => zlib.brotliDecompressSync(b, options),
  zstd: (b) => zlib.zstdDecompressSync(b, options),
  // Servers disagree about what this name means.
  deflate: (b) => {
    try {
      return zlib.inflateSync(b, options);
    } catch {
      return zlib.inflateRawSync(b, options);
    }
  },
};

// Throws when the bytes cannot be unpacked here.
export function unpack(encoding, bytes) {
  if (!UNPACK[encoding]) throw new Error(`cannot unpack ${encoding}`);
  return UNPACK[encoding](bytes);
}
// The same for callers that can wait, as they must in a browser. Gives null when it cannot be done.
export async function unpackLater(encodings, bytes) {
  try {
    return encodings.split(',').reduce((all, encoding) => unpack(encoding, all), bytes);
  } catch {
    return null;
  }
}

const YOUNG = 96 << 20; // Bytes that V8 counts as well, but only new objects can lie there
// Bytes in use, and how many this thread can use at all. C1_MEGABYTES sets a smaller number, as the tests do.
export function memory() {
  const { used_heap_size: heap, external_memory: outside, heap_size_limit: limit } = v8.getHeapStatistics();
  const { C1_MEGABYTES: given } = process.env;
  const most = limit - YOUNG;
  return { used: heap + outside, most: given ? Math.min(most, given * (1 << 20)) : most };
}
// Bytes that nobody on this computer uses, and how many it has.
export const free = () => os.freemem();
export const installed = () => os.totalmem();
// Nothing ends an analysis here but the memory that is there, see limit.js.
export const BOUND = {};
let gc;
// Gives back what nobody uses any more, so that memory() tells what is really needed.
export function collect() {
  if (!gc) {
    v8.setFlagsFromString('--expose-gc');
    gc = globalThis.gc ?? vm.runInNewContext('gc');
  }
  gc();
}
// Seconds that this thread has computed.
export function computed() {
  const { user, system } = process.threadCpuUsage?.() ?? process.cpuUsage();
  return (user + system) / 1e6;
}

// The part of the analysis that is written in Rust, core/. It lies beside the browser that a person uses, where
// scripts/interface.js puts it. C1_CORE names the folder of a build, as cargo calls it, and the tests use only that.
export const CORE = process.platform === 'win32' ? 'c1-core.exe' : 'c1-core';
function programPath() {
  if (process.env.C1_CORE !== undefined) return path.join(process.env.C1_CORE, 'release', CORE);
  const isTest = process.env.NODE_TEST_CONTEXT !== undefined;
  return isTest ? null : path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'browser', CORE);
}
/** What the program answers, { answer }, or { why } it gave none. */
export function native(verb, question) {
  const program = programPath();
  if (!program || !fs.existsSync(program)) return { why: 'there is no c1-core' };
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(question.length));
  const options = { input: Buffer.concat([size, question]), maxBuffer: 2 ** 32, windowsHide: true };
  const { status, stdout, stderr, error } = spawnSync(program, [verb], options);
  if (error || status !== 0) return { why: `c1-core: ${error?.message ?? stderr.toString().trim()}` };
  return { answer: stdout.subarray(8) };
}
