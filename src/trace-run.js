// Runs a recorded session once more with V8's interpreter hook on, for chosen scripts or functions. The replay gives
// the page every answer it got before, so it does the same again; only this time everything it does inside is written
// as well. docs/TRACER.md has the levels.
import fs from 'node:fs';
import os from 'node:os';
import { cutNote } from './browser-end.js';
import { TRACED, TRACED_WASM } from './build.js';
import { capture } from './capture.js';
import { knowsMakers, madeBy } from './made-scripts.js';
import { compareOrder, OrderBook } from './order.js';
import { RecordingReader } from './recording.js';
import { copyToReplay, leftNote, pieces } from './replay.js';
import { Store } from './store.js';
import { traceRoom } from './trace-room.js';

export const LEVELS = ['calls', 'calls+natives', 'steps', 'accesses', 'program', 'wasm'];
const SECONDS = 120;
// The engine follows what a script makes by who made it (`made=1`). Build 51 does not know that rule, and 52 only for
// code that runs at once. So the texts that the recording has are given to it as well. They and this limit can go when
// nobody has such a build any more.
const BY_MAKER = 2; // From this version of the rules on it needs no texts, see kRules in trace.cc
const MOST_MADE = 700; // A command line of Windows holds 32,767 characters, and Chromium needs some of them
const QUIET = 4000; // How long nothing may happen before the replay counts as over, in ms. The interpreter is slow.

const SOONEST = 1000;

/** The shortest quiet time after which a replay can be over: a page that once paused for long can do it again. */
export function soonestEnd(store, id) {
  const rows = store.all('SELECT data FROM events WHERE instance=?', id);
  const times = rows.map((row) => JSON.parse(row.data).at).filter(Number.isFinite);
  if (times.length < 2) return QUIET; // Nothing is known of its pauses
  times.sort((a, b) => a - b);
  const longest = times.reduce((most, at, n) => Math.max(most, n ? at - times[n - 1] : 0), 0);
  return Math.min(QUIET, Math.max(SOONEST, 3 * longest + 500));
}

// How the engine finds a script again in another run: its length and FNV-1a of its text, or of a WASM module's bytes.
export function scriptKey(source) {
  let hash = 2166136261;
  const units =
    typeof source === 'string' ? Array.from({ length: source.length }, (_, i) => source.charCodeAt(i)) : source;
  for (const unit of units) hash = Math.imul(hash ^ unit, 16777619);
  return `${units.length}.${hash >>> 0}`;
}

// `parts`: [{ source, start, end }], functions that begin from `start` to before `end`; for WASM these are numbers of
// functions. No part means everything.
// `fetch`: { start, offset }, the function and the bytecode that reads the instructions of a VM.
export function traceSwitch({ level = 'calls', parts = [], fetch, megabytes, made }) {
  if (!LEVELS.includes(level)) throw new Error(`A trace is one of ${LEVELS.join(', ')}`);
  const rules = [
    `level=${level}`,
    ...(megabytes ? [`max=${megabytes}`] : []),
    ...(fetch ? [`fetch=${fetch.start}.${fetch.offset}`] : []),
    ...(made ? ['made=1'] : []),
    ...parts.map(
      ({ source, key = scriptKey(source), start, end }) =>
        `script=${key}${end === undefined ? '' : `.${start}.${end}`}`,
    ),
  ];
  return `--c1-trace=${rules.join(';')}`;
}

// The scripts that `script` made in the recorded session, each text once: { key, source, scripts }, `scripts` being
// their numbers in the session.
function madeParts(store, id, script) {
  const texts = Map.groupBy(
    madeBy(store, id, script).filter((row) => row.kind !== 'wasm'),
    (row) => row.hash,
  );
  return [...texts].map(([hash, rows]) => {
    const source = store.get(hash).toString();
    return { key: scriptKey(source), source, scripts: rows.map((row) => row.id) };
  });
}
// What became of them in the replay. `unmet`: those whose exact text did not come again. `unwatched`: scripts that a
// watched one made in the replay, with a text that the recording does not have.
// `known`: whether the recording says who made which. The engine needs neither that nor the texts when it follows by
// maker, and then none is `left`.
function metOf(records, traced, made, { left, known }) {
  const isByMaker = traced.some((r) => r.fields.version >= BY_MAKER);
  const at = (r) => `${r.process}:${r.stream}:${r.fields.script}`;
  const watched = new Set(traced.map(at));
  const compiled = records.filter((r) => r.kind === 'ScriptCompiled');
  const keys = new Set(compiled.filter((r) => watched.has(at(r))).map((r) => scriptKey(r.fields.source ?? '')));
  const isMade = ({ process, stream, fields: { stack } }) =>
    stack?.length && watched.has(`${process}:${stream}:${stack[0].script}`);
  return {
    known: known || isByMaker,
    texts: made.length + left,
    unmet: made.filter(({ key }) => !keys.has(key)).flatMap(({ scripts }) => scripts),
    unwatched: compiled.filter((r) => r.fields.type === 1 && isMade(r) && !watched.has(at(r))).length,
    left: isByMaker ? 0 : left,
  };
}

// What somebody has to know about them, as sentences.
export function madeNotes({ known, texts, unmet, unwatched, left }, all = 'everything: true') {
  const out = [];
  if (!known) out.push(`this session does not say which script made which, so what this one made was not watched. ${all} watches every script`); // prettier-ignore
  const some = (list) => `${list.slice(0, 10).join(', ')}${list.length > 10 ? ' and more' : ''}`;
  if (left) out.push(`only ${texts - left} of the ${texts} texts that this script made were watched: more do not fit into a command line. ${all} watches every script`); // prettier-ignore
  if (unmet.length) out.push(`${unmet.length} scripts that it made in the recording did not come again with the same text: ${some(unmet)}`); // prettier-ignore
  if (unwatched) out.push(`${unwatched} scripts that it made in the replay were not watched, because the recording does not have their text. ${all} watches every script`); // prettier-ignore
  return out;
}

const AFTER = 1000; // How long a replay goes on when the request it runs for was sent again, in ms

/**
 * What tells capture() that a request, { url, method, body?, times }, was sent again: with the same bytes, or by a
 * script and without a body when it has none, since a picture can have the same address. `times`: so many like it have
 * to come, because the page sent others like it before. `isMet`: they did. `place`: how many to its address came up to
 * the last of them.
 */
export function sentAgain(room, { url, method, body, times = 1 }, after = AFTER) {
  const wanted = body && room.put(body);
  const plain = (address) => address.split('#')[0];
  const isIt = (row) =>
    plain(row.url) === plain(url) &&
    (wanted ? row.req_body === wanted : !row.req_body && JSON.parse(row.initiator ?? '{}').type === 'script');
  let met = 0;
  let place = 0;
  return {
    get place() {
      return place;
    },
    get isMet() {
      return met > 0;
    },
    enough(instance) {
      const rows = () => room.all('SELECT url, req_body, initiator FROM requests WHERE instance=? AND method=?', instance, method); // prettier-ignore
      // The body of a request can become known a moment after the request, and then it may be another one.
      const there = rows().filter((row) => plain(row.url) === plain(url));
      const last = there.map(isIt).reduce((found, is, n) => (is ? [...found, n] : found), [])[times - 1];
      const isThere = last !== undefined;
      place = isThere ? last + 1 : 0;
      met = isThere ? met || Date.now() : 0;
      return met > 0 && Date.now() - met >= after;
    },
  };
}

/**
 * How a replay went that was ended when it had done enough: what it did not come to is no difference. What it did read
 * and was told otherwise is one (`others` and `unsure`, see unkept.js).
 */
export function soFar(report) {
  if (!report?.able || report.same || report.real || report.exact === false) return report;
  const { left, first, problems, unsure = [] } = report;
  const others = (report.others ?? []).filter((x) => !x.isCut);
  if (!left && others.length === (report.others ?? []).length) return report;
  return { ...report, left: 0, others, same: !first && !problems.length && !others.length && !unsure.length };
}

/**
 * The order in which code started, up to the moment when the page sent the request that such a replay is for: nothing
 * in it waits for the network, so an answer can come later than in the recording, and it ends soon after. `recorded`:
 * the order of the recording, `place`: see sentAgain(). Undefined when the replay did not say when that was.
 */
export function orderUntil(recorded, records, { url, place }) {
  const plain = (address) => address?.split('#')[0];
  const sent = records.filter((r) => r.kind === 'RequestStart' && plain(r.fields.url) === plain(url));
  const at = (sent[place - 1] ?? sent.at(-1))?.time;
  if (at === undefined) return undefined;
  const book = new OrderBook();
  for (const r of records) book.add(r);
  return compareOrder(recorded, book.threads(Number(at) / 1000));
}

/** Why a replay has no trace of the script, for its error. */
export function unreached({ late, replay, killed }) {
  const why = [
    late && `it was ended after ${late} seconds, while the page was still at work`,
    killed,
    leftNote(replay)?.replace(/, so this may not be what ran then$/, ''),
    replay?.exact === false && 'record the page again',
  ].filter(Boolean);
  return `The replay did not reach this script${why.length ? `: ${why.join('; ')}` : ''}`;
}

/** What somebody has to know who reads the trace of a replay, as sentences. `run` is what traceRun gives. */
export function runNotes({ killed, late, isBusy, replay, made }, all) {
  const still = 'so what it did later is missing';
  return [
    killed,
    late && `the replay was ended after ${late} seconds, while the page was still at work, ${still}`,
    isBusy && `the page was still busy when the replay ended, ${still}`,
    leftNote(replay),
    ...(made ? madeNotes(made, all) : []),
  ].filter(Boolean);
}

// A trace can be larger than what Node reads at once.
function readWhole(file) {
  const reader = new RecordingReader();
  const records = [];
  for (const { bytes } of pieces(file)) for (const r of reader.feed(bytes)) records.push(r);
  return { records, problems: reader.finish() };
}

// The recording of that replay, how well it went (`replay`, see replay.js), and `traced`: what the hook found of the
// chosen parts. `want.follow` is the number of a script whose made scripts are watched as well; then `made` says what
// became of them, with `left`: how many texts did not fit into the command line. What is missing in it is said by
//   late     the seconds after which a replay that was still running was ended
//   isBusy   nothing was heard of the page for long, but it was still computing
//   killed   what is missing when the browser did not close
//   room     how long the trace could get and why, in words
//   isCut    it ended soon after the request `until` was sent again, which is as sentAgain() takes it
//   isMet    whether that request was sent at all
// `keep`: a file that gets the recording as well.
export async function traceRun(store, id, want, { seconds = SECONDS, keep, until, after } = {}) {
  const { megabytes, why } = traceRoom(os.tmpdir()); // For each thread of the page
  const room = Store.temporary();
  const isFollowed = want.follow !== undefined && want.level !== 'wasm';
  const all = isFollowed ? madeParts(store, id, want.follow) : [];
  const followed = all.slice(0, MOST_MADE);
  const parts = [...(want.parts ?? []), ...followed];
  try {
    const copy = copyToReplay(store, id, room);
    let recording = { records: [], problems: [] };
    let killed = false;
    let isCut = false;
    const again = until && sentAgain(room, until, after);
    const made = await capture(room, copy.url, {
      headless: true,
      replay: copy,
      args: [traceSwitch({ megabytes, made: isFollowed, ...want, parts })],
      flags: want.level === 'wasm' ? [...TRACED, ...TRACED_WASM] : TRACED, // For a replay that has flags of its own
      idle: QUIET,
      soonest: soonestEnd(store, id),
      timeout: seconds * 1000,
      ...(again && {
        enough: (instance) => {
          isCut = again.enough(instance);
          return isCut;
        },
      }),
      recorded: (file, end) => {
        recording = readWhole(file);
        if (keep) fs.copyFileSync(file, keep);
        ({ killed } = end);
      },
    });
    const hasGap = (what) => room.all('SELECT id FROM gaps WHERE instance=? AND what=?', made, what).length > 0;
    const traced = recording.records.filter((r) => r.kind === 'Traced');
    const { replay: report } = JSON.parse(room.instance(made).config);
    if (traced.some((r) => !r.fields.result)) throw new Error('V8 would not start the trace');
    if (isCut && report?.order?.length) {
      const recorded = JSON.parse(room.get(JSON.parse(copy.config).order));
      report.order = orderUntil(recorded, recording.records, { url: until.url, place: again.place }) ?? report.order;
    }
    return {
      recording,
      traced,
      room: want.megabytes ? undefined : why,
      killed: killed ? cutNote(recording.problems) : undefined,
      late: hasGap('timeout') ? seconds : undefined,
      isBusy: hasGap('busy'),
      replay: isCut ? soFar(report) : report,
      isCut,
      isMet: again?.isMet,
      ...(isFollowed && {
        made: {
          ...metOf(recording.records, traced, followed, {
            left: all.length - followed.length,
            known: knowsMakers(store, id),
          }),
          ...(isCut && { unmet: [] }), // They may have come later
        },
      }),
    };
  } finally {
    room.remove();
  }
}
