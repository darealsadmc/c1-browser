// Gives a saved session what a replay needs, and says how a replay went. docs/REPLAY.md explains the whole of it.
import { buildNote, RECORDED } from './build.js';
import fs from 'node:fs';
import path from 'node:path';
import { NOBODY_KNOWN, RealmPlaces } from './hidden-places.js';
import { compareOrder, knowsParser, OrderBook } from './order.js';
import { ScriptBook } from './script-table.js';
import { SocketBook } from './socket-table.js';
import { compareReplay, makeTapes, readAnswers, readTapes } from './tape.js';
import { apisOf, UnkeptBook, unlike } from './unkept.js';

const PIECE = 8 << 20;

// The bytes of recordings, as readAnswers() takes them.
export function* pieces(files) {
  for (const [i, file] of [files].flat().entries()) {
    const fd = fs.openSync(file);
    try {
      const piece = Buffer.alloc(PIECE);
      for (let n, first = true; (n = fs.readSync(fd, piece, 0, PIECE, null)); first = false) {
        yield { bytes: Buffer.from(piece.subarray(0, n)), part: first && i > 0 };
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}

// What to add to a session's settings so that it can be replayed: { tape, order } name stored files. `exact` is false
// when the recording is from a browser that did not keep every answer.
// `places` (RealmPlaces) says whose each page and worker is, for the answers that an agent may be told. `scripts` and
// `sockets` are a ScriptBook and a SocketBook that read the same recording. `unkept` is what UnkeptBook read: no replay
// can give it back, so the report compares it.
export function keepTape(
  store,
  realms,
  threads = [],
  { places, scripts = new ScriptBook(), sockets = new SocketBook(), unkept = [] } = {},
) {
  if (!realms.length) return {};
  const order = threads.length ? { order: store.put(Buffer.from(JSON.stringify(threads))) } : {};
  // Which page each tape belongs to, as records name it: so an event leads to its place in the tape.
  const known = (run, { process, stream }) =>
    run.place
      ? { ...run, place: { ...run.place, script: scripts.number(`${process}:${stream}`, run.place.script) } }
      : run;
  const pages = realms.map((r) => [r.process, r.stream, r.realm]);
  return {
    tape: store.put(makeTapes(realms, known, threads, [...scripts.tables(), ...sockets.tables()])),
    scripts: true,
    sockets: true,
    exact: realms.every((r) => !!r.exact),
    realms: pages,
    tape_places: realms.map(({ home, process }) => (home ? places.of(home, process) : [NOBODY_KNOWN])),
    unkept: store.put(Buffer.from(JSON.stringify(unkept))),
    ...order,
  };
}

/** `seen` gets each record once more. */
export function readRun(files, seen = () => {}) {
  const [order, places, scripts] = [new OrderBook(), new RealmPlaces(), new ScriptBook()];
  const [sockets, unkept] = [new SocketBook(), new UnkeptBook()];
  const each = (r) => {
    order.add(r);
    scripts.add(r);
    sockets.add(r);
    unkept.add(r);
    if (r.kind === 'StreamBegin' || r.kind === 'RealmBegin') places.began(r);
    if (r.kind === 'RealmBegin') places.add(r.process, r.fields, r.time);
    seen(r);
  };
  return {
    ...readAnswers(pieces(files), each),
    threads: () => order.threads(),
    places,
    scripts,
    sockets,
    unkept: unkept.readings(),
  };
}

// The settings of a session, with a tape made now if its recording was kept but none was made yet, or one that does
// not say which scripts or WebSockets there are or what was read of the things that no replay gives back.
export function tapeOf(store, source) {
  const config = JSON.parse(source.config ?? '{}');
  const file = path.join(store.dir, 'recordings', `${source.id}.c1rec`);
  if ((config.tape && config.scripts && config.sockets && config.unkept) || !fs.existsSync(file)) return config;
  const { realms, threads, places, scripts, sockets, unkept } = readRun(file);
  const made = { ...config, ...keepTape(store, realms, threads(), { places, scripts, sockets, unkept }) };
  store.update('instances', source.id, { config: JSON.stringify(made) });
  return made;
}

/**
 * Whether Brave's shields were on in a session. They change answers and run code of their own in every page before the
 * page's, so a replay without them begins in another way. The recording of a person does not say it, but has that code.
 */
export function hadShields(store, source) {
  const { shields } = JSON.parse(source.config ?? '{}');
  const own = "SELECT 1 FROM scripts WHERE instance=? AND world LIKE 'Brave itself%' LIMIT 1";
  return shields ?? store.all(own, source.id).length > 0;
}
/** A copy of a session in another store, to be replayed there. Its recording stays behind: the tape is made first. */
export function copyToReplay(store, id, room) {
  tapeOf(store, store.instance(id));
  return room.instance(store.copyInstance(id, room));
}

// For recordings that did not keep the seed of Math.random. Flags given here take the place of those that the browser
// gives its page processes for the recorder, so they are repeated: without them optimised code asks past the recorder.
const FLAGS = ['--random-seed=1', ...RECORDED];

// What the browser is started with. No name leads to a server, and WebRTC may not go around that: a replay is for
// looking at what happened, and recorded values must not reach anybody as if they were new.
// `flags`: more for V8, which have to be repeated for the same reason.
export function replaySwitches(tapeFile, exact, flags = []) {
  return [
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ...(exact ? [] : [`--js-flags=${[...FLAGS, ...flags].join(' ')}`]),
    // Nobody has to wait for a timer again: the clocks say what they said then.
    ...(tapeFile ? [`--c1-replay=${tapeFile}`, '--c1-replay-fast'] : []),
  ];
}

// `source` are the settings of the replayed session, `file` the recording of the replay. `shields`: whether they were
// on.
export function judge(store, source, file, { shields = false } = {}) {
  if (!source.tape) return { able: false, why: 'the session was saved without the answers its pages were given' };
  const { realms, threads, problems, unkept } = readRun(file);
  // A browser that knows of answers records them in a replay too.
  if (!realms.some((r) => r.exact)) return { able: false, why: 'this browser cannot give recorded answers', problems };
  const report = compareReplay(readTapes(store.get(source.tape)), pieces(file), { exact: source.exact });
  const recorded = source.order ? JSON.parse(store.get(source.order)) : [];
  const order = recorded.length ? compareOrder(recorded, threads()) : [];
  // A session with nothing but workers has no document, and one without an order says so elsewhere.
  const isParserKnown = knowsParser(recorded) || recorded.every((t) => t.worker);
  const others = source.unkept ? unlike(JSON.parse(store.get(source.unkept)), unkept) : [];
  // Without the shields these are the same on the same computer.
  const unsure = source.unkept || !shields ? [] : apisOf(unkept);
  const same = report.same && !others.length && !unsure.length;
  return { able: true, exact: source.exact, ...report, same, others, unsure, order, isParserKnown };
}

// Whether code started in another order than in the recording. One of the two may simply go on for longer.
export const leftOrder = (report) =>
  Boolean(report.gaveUp?.length) || (report.order ?? []).some((t) => t.expected && t.got);

// What the page read of the things that no replay gives back: null when it was the same as then.
function notBack({ others = [], unsure = [] }) {
  if (others.length) return `the page read other values of ${apisOf(others).join(', ')} than then`;
  return unsure.length ? `nobody knows whether the page read the recorded values of ${unsure.join(', ')}` : null;
}

// For everything that is read out of a replay which did not go as the recording, in numbers only. Null when it did.
export function leftNote(report) {
  const so = 'so this may not be what ran then';
  if (report?.same && leftOrder(report))
    return `the replay gave every recorded answer again, but the page's code started in another order, ${so}`;
  if (!report || report.same) return null;
  if (!report.able) return `the replay could not give back recorded answers (${report.why}), ${so}`;
  const { handedBack, calls, real, left, exact, notKept } = report;
  const other = noteOf(report) && ` (${noteOf(report)})`;
  if (!real && !left && notBack(report)) return `${notBack(report)}, ${so}`;
  if (!real && !left) return `the replay left the recorded way, ${so}`;
  const old = exact ? '' : '; the recording is from an older browser and does not hold every answer';
  const lost = notKept ? `; the recorder did not keep ${notKept} that came too fast or were too large` : '';
  const more = left ? `; ${left} recorded ones were not asked for` : '';
  return `the replay left the recorded way: ${handedBack} of ${calls} answers came from the recording and ${real} from this browser${lost}${more}${old}${other}, ${so}`;
}

const noteOf = ({ builds }) => (builds ? buildNote(builds.recorded, builds.replayed) : '');
const times = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// What a page can read without the recording knowing of it, as far as somebody found it: docs/REPLAY.md, "What is not
// recorded".
export const UNRECORDED =
  'What is not recorded can differ. Known so far: performance.toJSON(), times of an animation and the computed style of something that moves before build 53, the boundary of a FormData body, and in WebRTC the session number, the ice-ufrag and the certificate. There can be more.';
const place = (w) => (w ? ` at ${w.url || 'code without an address'}:${w.line}:${w.column}` : '');

// The report in short sentences.
export function tell(report) {
  if (!report.able) return [`No recorded answers were given back: ${report.why}.`];
  const other = noteOf(report);
  const out = [
    ...(other ? [`${other}.`] : []),
    report.same
      ? `All ${times(report.calls, 'recorded answer')} were given again. ${UNRECORDED}`
      : `${report.handedBack} of ${times(report.calls, 'answer')} came from the recording, ${report.real} from this browser${report.left ? `; ${report.left} recorded ones were not asked for` : ''}.`,
  ];
  if (report.notKept)
    out.push(`The recorder did not keep ${times(report.notKept, 'answer')}, too many or too large at once.`);
  if (!report.exact) out.push('The recording is from an older browser and does not hold every answer.');
  if (report.isParserKnown === false)
    out.push(
      'The recording is from a browser that did not write down how far a document was read when other code ran, or when an answer had arrived. Both can be at another moment here.',
    );
  const values = notBack(report);
  if (values) out.push(`Not given back: ${values}.`);
  const f = report.first;
  if (f) out.push(`First difference: ${f.api || 'a page'}, call ${(f.call ?? 0) + 1}${place(f.who)}: ${f.why}.`);
  if (report.renamed)
    out.push(`${times(report.renamed, 'blob')} got another address than before; browsers make a new one each time.`);
  for (const t of report.order) {
    if (!t.expected && !t.got) continue;
    const next = `then came "${t.got ?? 'nothing'}" and not "${t.expected ?? 'nothing'}"`;
    out.push(`Order in ${t.url || 'a page'}: the same for ${times(t.same, 'start')} of code, ${next}.`);
  }
  for (const { waitedFor, instead } of report.gaveUp ?? [])
    out.push(
      `The recorded order was given up in one thread, because too much of it never came. It waited for "${waitedFor}", and "${instead}" went first. From there on code started as it came.`,
    );
  for (const p of report.problems) out.push(`Problem: ${p}`);
  return out;
}
