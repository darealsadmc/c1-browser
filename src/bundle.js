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
import { knownBuild } from './build.js';
import { isProgram } from './kept-program.js';
import { leaveOut } from './leave-out.js';
import { tapeOf } from './replay.js';
import { notKept, readTapes } from './tape.js';

export const ENDING = '.c1bundle';
const FORMAT = 'c1-bundle';
const VERSIONS = [1, 2]; // 2 has decoded programs behind the recording
const LARGEST = 1 << 30; // Bytes, unpacked
const LONGEST_HEAD = 1 << 20;
const LINE_END = 10;

const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const isBundle = (file) => path.extname(String(file)).toLowerCase() === ENDING;

/**
 * `files` are the parts of a recording, `programs` from kept-program.js, `build` from build.js, `without`
 * from Session.unasked. Gives { size, parts }.
 */
export function writeBundle(files, to, { url = '', programs = [], build = {}, without } = {}) {
  const whole = files.map((file) => fs.readFileSync(file));
  const parts = without ? leaveOut(whole, without) : whole;
  const decoded = programs.length ? Buffer.from(JSON.stringify(programs)) : undefined;
  const total = parts.reduce((n, p) => n + p.length, decoded?.length ?? 0);
  if (total + LONGEST_HEAD > LARGEST)
    throw new Error('The recording is larger than 1 GB, which is too much for one file');
  const about = (p) => ({ size: p.length, sha256: digestOf(p) });
  const head = {
    ...{ format: FORMAT, version: decoded ? 2 : 1, made: new Date().toISOString() },
    ...{ url, build, parts: parts.map(about) },
    ...(decoded && { programs: about(decoded) }),
  };
  const bytes = gzipSync(
    Buffer.concat([Buffer.from(`${JSON.stringify(head)}\n`), ...parts, ...(decoded ? [decoded] : [])]),
  );
  fs.writeFileSync(to, bytes, { flag: 'wx' }); // Never over another file
  return { size: bytes.length, parts: parts.length };
}

function programsIn(bytes) {
  let programs;
  try {
    programs = JSON.parse(bytes.toString());
  } catch {} // Then they are none.
  if (!Array.isArray(programs) || !programs.every(isProgram))
    throw new Error('The programs in this bundle are damaged');
  return programs;
}

/** Takes a bundle apart: { made, url, build, parts: [bytes], programs }. Throws when it is none or was changed. */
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
  if (!VERSIONS.includes(head.version))
    throw new Error(`This bundle has version ${Number(head.version)}, this C1 knows ${VERSIONS.join(' and ')}`);
  if (!Array.isArray(head.parts) || !head.parts.length) throw new Error('This bundle has no recording in it');
  let at = end + 1;
  const next = ({ size, sha256 } = {}) => {
    const part = Number.isInteger(size) && size >= 0 ? all.subarray(at, at + size) : undefined;
    if (!part || part.length !== size || digestOf(part) !== sha256)
      throw new Error('The recording in this bundle was changed');
    at += size;
    return part;
  };
  const parts = head.parts.map(next);
  const programs = head.version === 2 ? programsIn(next(head.programs ?? undefined)) : [];
  if (at !== all.length) throw new Error('This bundle has something behind its recording');
  return { made: String(head.made), url: String(head.url), build: knownBuild(head.build ?? {}), parts, programs };
}

/** Calls `use(folder, programs, build)` with a folder that holds the recording, and removes it afterwards. */
export function withBundle(file, use) {
  const { parts, programs, build } = readBundle(file);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-bundle-'));
  try {
    for (const [n, bytes] of parts.entries()) {
      // Named the way the browser names its parts, see src/opened.js.
      const number = String(n + 1).padStart(5, '0');
      fs.writeFileSync(path.join(folder, `c1-00000000-000000-000-${number}.c1rec`), bytes);
    }
    return use(folder, programs, build);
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
  const tapes = config.tape ? readTapes(store.get(config.tape)) : [];
  const kept = tapes.map(({ url, apis }) => {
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
    'answers of the browser that were too many or too large at once': notKept(tapes).map(
      ({ api, count, of }) => `${api}: ${count} of ${of}`,
    ),
    'the page itself': web.some((r) => pageOf(r.url) === page && r.resp_body) ? [] : [page],
    'answers of the server': web.filter((r) => !r.status && !r.error).map(address),
    'parts of what was sent or received': gaps.map((g) => `${g.what}: ${g.detail}`),
  };
  const missing = Object.entries(parts).filter(([, items]) => items.length);
  return { kept, missing: missing.map(([what, items]) => ({ what, total: items.length, items })) };
}
