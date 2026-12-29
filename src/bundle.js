// One recording as one file that somebody else can replay: all parts of it, and a list of what a replay will lack. The
// file is gzip over one line of JSON and the parts behind it. It holds everything the recording has, also cookies and
// tokens, so it is only for people who may see them; `share` takes them out, but its files cannot be replayed.
//
// A bundle can come from anybody. Only known fields are read, every part has to fit its digest, and what is missing is
// looked up again and not believed.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tapeOf } from './replay.js';
import { readTapes } from './tape.js';

export const ENDING = '.c1bundle';
const FORMAT = 'c1-bundle';
const VERSION = 1;
const LARGEST = 1 << 30; // Bytes, unpacked
const LONGEST_HEAD = 1 << 20;
const LINE_END = 10;

const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const isBundle = (file) => path.extname(String(file)).toLowerCase() === ENDING;

/** `files` are the parts of a recording. Gives { size, parts }. */
export function writeBundle(files, to, { url = '' } = {}) {
  const parts = files.map((file) => fs.readFileSync(file));
  const total = parts.reduce((n, p) => n + p.length, 0);
  if (total + LONGEST_HEAD > LARGEST)
    throw new Error('The recording is larger than 1 GB, which is too much for one file');
  const about = parts.map((p) => ({ size: p.length, sha256: digestOf(p) }));
  const head = { format: FORMAT, version: VERSION, made: new Date().toISOString(), url, parts: about };
  const bytes = gzipSync(Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), ...parts]));
  fs.writeFileSync(to, bytes, { flag: 'wx' }); // Never over another file
  return { size: bytes.length, parts: parts.length };
}

/** Takes a bundle apart: { made, url, parts: [bytes] }. Throws when it is none, or when a part was changed. */
export function readBundle(file) {
  let all;
  try {
    all = gunzipSync(fs.readFileSync(file), { maxOutputLength: LARGEST });
  } catch (e) {
    throw new Error('This is no bundle, or it is damaged', { cause: e });
  }
  const end = all.subarray(0, LONGEST_HEAD).indexOf(LINE_END);
  let head;
  try {
    head = JSON.parse(all.toString('utf8', 0, Math.max(0, end)));
  } catch {} // Then it is none.
  if (head?.format !== FORMAT) throw new Error('This is no bundle');
  if (head.version !== VERSION)
    throw new Error(`This bundle has version ${Number(head.version)}, this C1 knows ${VERSION}`);
  if (!Array.isArray(head.parts) || !head.parts.length) throw new Error('This bundle has no recording in it');
  let at = end + 1;
  const parts = head.parts.map(({ size, sha256 } = {}) => {
    const part = Number.isInteger(size) && size >= 0 ? all.subarray(at, at + size) : undefined;
    if (part?.length !== size || digestOf(part) !== sha256) throw new Error('The recording in this bundle was changed');
    at += size;
    return part;
  });
  if (at !== all.length) throw new Error('This bundle has something behind its recording');
  return { made: String(head.made), url: String(head.url), parts };
}

/** Calls `use(folder)` with a folder that holds the recording of a bundle, and removes it afterwards. */
export function withBundle(file, use) {
  const { parts } = readBundle(file);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-bundle-'));
  try {
    for (const [n, bytes] of parts.entries()) {
      // Named the way the browser names its parts, see src/opened.js.
      const number = String(n + 1).padStart(5, '0');
      fs.writeFileSync(path.join(folder, `c1-00000000-000000-000-${number}.c1rec`), bytes);
    }
    return use(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

const CHANCE = /^(crypto\.(getrandomvalues|randomuuid)|math\.random|subtlecrypto\.)/i;
const CLOCK = /^(date\.now|performance\.(now|timeorigin)|new date)/i;
const pageOf = (url) => url.split('#')[0];

/**
 * What a replay of this session has and lacks:
 *   kept     [{ page, chance, clock, answers }]   how many answers of the browser each page gets again
 *   missing  [{ what, total, items }]             nothing when the replay has all that was recorded
 */
export function completeness(store, id) {
  const instance = store.instance(id);
  const config = tapeOf(store, instance);
  const kept = !config.tape
    ? []
    : readTapes(store.get(config.tape)).map(({ url, apis }) => {
        const count = (wanted) =>
          [...apis]
            .filter(([api]) => wanted.test(api))
            .reduce((n, [, runs]) => n + runs.reduce((m, r) => m + r.count, 0), 0);
        return { page: url, chance: count(CHANCE), clock: count(CLOCK), answers: count(/./) };
      });
  const requests = store.all('SELECT url, method, status, error, resp_body FROM requests WHERE instance=?', id);
  const web = requests.filter((r) => /^https?:/.test(r.url));
  const page = pageOf(instance.url ?? '');
  const address = (r) => `${r.method} ${r.url}`;
  const gaps = store.all('SELECT what, detail FROM gaps WHERE instance=?', id);
  const parts = {
    'the answers of the browser: times, random numbers and keys will be others': config.tape ? [] : [page],
    'some answers of the browser, which were only counted': config.tape && !config.exact ? [page] : [],
    'the page itself': web.some((r) => pageOf(r.url) === page && r.resp_body) ? [] : [page],
    'answers of the server': web.filter((r) => !r.status && !r.error).map(address),
    'parts of what was sent or received': gaps.map((g) => `${g.what}: ${g.detail}`),
  };
  const missing = Object.entries(parts).filter(([, items]) => items.length);
  return { kept, missing: missing.map(([what, items]) => ({ what, total: items.length, items })) };
}
