// "If the page had read something else here, then this would follow." Runs a recorded page again offline with one
// answer changed, next to a
// run with nothing changed, and says whether what was expected came true. The expectation is stated first, so it
// cannot be fitted to what
// happened. Both runs live in a store of their own that is removed afterwards: what a page packs for a changed answer
// is not kept.
import { ANSWER, plainName, spokenName } from './answers.js';
import { capture } from './capture.js';
import { inputsOf, letReal, readBack } from './read-back.js';
import { leftNote, tapeOf } from './replay.js';
import { asReplayed, comparable, isAnyMissed, isValue, sentIn, toCompare } from './sent-fields.js';
import { Store } from './store.js';
import { makeTapes, readTables, readTapes } from './tape.js';
import { fromPage } from './untrusted.js';

export const EXPECT = ['changes', 'same', 'contains', 'lacks'];
const SHOWN = 30;

const isText = (kind) => kind === ANSWER.latin1 || kind === ANSWER.utf16;
const isNumber = (kind) => kind === ANSWER.number || kind === ANSWER.integer;

// The recorded answer with another value of the same sort, or null when `value` does not fit it.
function otherAnswer(run, value) {
  if (isNumber(run.kind))
    return value.trim() !== '' && Number.isFinite(Number(value))
      ? { ...run, kind: ANSWER.number, number: Number(value) }
      : null;
  if (run.kind === ANSWER.true || run.kind === ANSWER.false)
    return /^(true|false)$/.test(value) ? { ...run, kind: ANSWER[value] } : null;
  if (!isText(run.kind)) return null;
  const wide = [...value].some((c) => c.codePointAt(0) > 255);
  return { ...run, kind: wide ? ANSWER.utf16 : ANSWER.latin1, text: Buffer.from(value, wide ? 'utf16le' : 'latin1') };
}

// The same question under another name: a worker asks WorkerNavigator and not Navigator.
function isTwin(a, b) {
  const [[one, name], [other, wanted]] = [a.split('.'), b.split('.')];
  return name === wanted && one !== other && (one === `worker${other}` || other === `worker${one}`);
}

// `page` and `call` (both from 1) narrow it down to one page and one call of it; without them every call gets the
// value.
export function changeTape(tape, { api, value, page, call }) {
  const realms = readTapes(tape);
  const names = [...new Set(realms.flatMap((r) => [...r.apis.keys()]))];
  const wanted = names.filter((n) => plainName(n) === plainName(api));
  if (!wanted.length) {
    const near = names.filter((n) => plainName(n).includes(plainName(api).split('.').at(-1))).slice(0, 8);
    throw new Error(`The page never asked ${api}${near.length ? `; it asked ${near.join(', ')}` : ''}`);
  }
  let times = 0;
  const changed = makeTapes(
    realms,
    (run, realm) => {
      if (!wanted.includes(run.api) || (page && realms[page - 1] !== realm)) return run;
      const at = call ? call - 1 : run.first;
      const count = call ? 1 : run.count;
      if (at < run.first || at >= run.first + run.count) return run;
      const next = otherAnswer(run, value);
      if (!next)
        throw new Error(
          `${run.api} gave another sort of answer than "${value}"; only numbers, texts, true and false can be changed`,
        );
      times += count;
      // A run only knows the line of its first call.
      const later = (r, first) => ({ ...r, first, place: first === run.first ? run.place : undefined });
      return [
        { ...run, count: at - run.first },
        { ...later(next, at), count },
        { ...later(run, at + count), count: run.first + run.count - at - count },
      ].filter((r) => r.count);
    },
    [],
    readTables(tape),
  );
  if (!times) throw new Error(`There is no such call of ${api}; see calls`);
  const twins = names.filter((n) => !wanted.includes(n) && isTwin(plainName(n), plainName(wanted[0])));
  return { tape: changed, api: wanted[0], times, ...(twins.length && { not_changed: twins.map(spokenName) }) };
}

const sentWithout = (messages) =>
  `the page sent ${messages} ${messages === 1 ? 'message' : 'messages'} through a connection that a replay does not open, so what the change does to ${messages === 1 ? 'it' : 'them'} is not known`;
const lostNote = (n) =>
  `the body of ${n} ${n === 1 ? 'request' : 'requests'} was not recorded, so what the change does to ${n === 1 ? 'it' : 'them'} is not known`;
export const missedNote = ({ messages, bodies }) =>
  [messages > 0 && sentWithout(messages), bodies.length > 0 && lostNote(bodies.length)].filter(Boolean).join(', and ');
const nothingNote = (where, missed) =>
  isAnyMissed(missed)
    ? `There is nothing else to compare: ${missedNote(missed)}`
    : `Nothing the page sent has "${where}" in its address or field name`;
// As an answer.
export function notCompared(missed) {
  if (!isAnyMissed(missed)) return {};
  const { messages, connections, bodies } = missed;
  const why = missedNote(missed);
  const left = {
    ...(messages > 0 && { messages, connections: names(connections) }),
    ...(bodies.length > 0 && { requests: names(bodies) }),
  };
  return { not_compared: { ...left, why } };
}

// `before` are the recorded visit and the run with nothing changed: what differs between those moves by itself.
// `unsure`: fields that hold a recorded result which may be another one now, or null when it can be any field. That
// they are the same says nothing.
export function judge(runs, changedRun, { expect, where = '', text }, unsure = []) {
  const { before, after, missed } = toCompare(runs, changedRun, where);
  const names = comparable(before, after, unsure).filter((f) => f.includes(where));
  if (!names.length)
    return {
      result: 'undecided',
      why: nothingNote(where, missed),
      missed,
    };
  const steady = names.filter((f) => before.every((run) => run[f] === before[0][f]));
  const changed = steady.filter((f) => after[f] !== before[0][f]);
  const open = steady.filter((f) => !changed.includes(f) && (!unsure || unsure.includes(f)));
  const counts = {
    fields: names.length,
    moves_by_itself: names.length - steady.length,
    changed,
    ...(open.length && { unsure: open }),
    missed,
  };
  const undecided = (why) => ({ result: 'undecided', why, ...counts });
  const verdict = (ok, why) => ({ result: ok ? 'pass' : 'fail', why, ...counts });
  if (expect === 'changes' || expect === 'same') {
    if (!steady.length)
      return {
        result: 'undecided',
        why: 'Every field here also differs between two runs with nothing changed',
        ...counts,
      };
    if (changed.length)
      return verdict(expect === 'changes', `${changed.length} of ${steady.length} steady fields became different`);
    if (open.length)
      return undecided(
        `No field became different, but ${open.length} of ${steady.length} hold results of the recording that may be other ones now`,
      );
    if (isAnyMissed(missed)) return undecided(`No field became different, but ${missedNote(missed)}`);
    // Something hashed together with a random number looks different every time, whether the change reached it or
    // not.
    if (counts.moves_by_itself)
      return {
        result: 'undecided',
        why: 'No steady field changed, but others move by themselves and could hide it',
        ...counts,
      };
    return verdict(expect === 'same', 'No field became different');
  }
  const has = (run) => names.some((f) => isValue(f) && run[f]?.includes(text));
  if (open.length && !has(after))
    return undecided('The text is missing, but some fields hold results of the recording that may be other ones now');
  if (isAnyMissed(missed) && !has(after)) return undecided(`The text is missing, but ${missedNote(missed)}`);
  if (has(before[0]) !== has(before.at(-1)))
    return { result: 'undecided', why: 'The text comes and goes with nothing changed', ...counts };
  if (has(after) === has(before[0])) {
    return {
      result: 'undecided',
      why: `The text is ${has(after) ? 'there' : 'missing'} with and without the change, so this says nothing about it`,
      ...counts,
    };
  }
  return verdict(
    has(after) === (expect === 'contains'),
    `With the change the text is ${has(after) ? 'there' : 'not there'}`,
  );
}

// Which calls each API got in one replay, all pages together.
const asked = (tape) => {
  const out = new Map();
  for (const { apis } of readTapes(tape)) {
    for (const [api, runs] of apis) out.set(api, (out.get(api) ?? 0) + runs.reduce((n, r) => n + r.count, 0));
  }
  return out;
};

// Gives `use` a way to replay a session with other answers: `again(asks)` for a changed run, `again()` for one with
// nothing changed; each { sent, report, asked, change, scripts }. The runs are gone when `use` is done.
// `again(null, prepare)` lets prepare(room, id) change the copy that is replayed, and `tape(recorded, config)` makes
// the answers for every run. `again(asks, null, found)` lets the browser answer from these results of readBack() on.
export async function replaying(store, id, { tape: retape, ...options }, use) {
  const source = store.instance(id);
  const config = tapeOf(store, source);
  if (!config.tape || !config.exact)
    throw new Error(
      `Session ${id} does not hold every answer its page was given, so nothing in it can be changed. Capture it with the C1 browser`,
    );
  const kept = store.get(config.tape);
  const recorded = retape?.(kept, config) ?? kept;
  const room = Store.temporary();
  const again = async (asks, prepare, found) => {
    const { tape: given = retape && recorded, ...change } = asks ? changeTape(recorded, asks) : {};
    const tape = found ? withReal(given || recorded, found) : given;
    const from = store.copyInstance(id, room);
    if (tape) room.update('instances', from, { config: JSON.stringify({ ...config, tape: room.put(tape) }) });
    prepare?.(room, from);
    let inputs = null;
    const readAfter = (file) => {
      inputs = inputsOf(file);
    };
    const about = { headless: true, ...options, readAfter, replay: room.instance(from) };
    const made = await capture(room, source.url, about);
    const { replay: report, tape: got } = JSON.parse(room.instance(made).config);
    return {
      sent: sentIn(room, made),
      report,
      asked: got ? asked(room.get(got)) : new Map(),
      change,
      inputs,
      scripts: textsOf(room, made),
    };
  };
  try {
    return await use(again, recorded);
  } finally {
    room.remove();
  }
}

function withReal(tape, found) {
  const realms = readTapes(tape);
  return makeTapes(realms, letReal(found, realms));
}

const textsOf = (room, id) =>
  new Set(room.all('SELECT hash FROM scripts WHERE instance=?', id).map((s) => room.get(s.hash).toString()));

// Why a changed run says nothing, if it does not.
function useless(changed) {
  if (!changed.report?.able) return NO_ANSWERS(changed.report);
  const { api, times } = changed.change;
  const asks = changed.report.pages.flatMap((p) => p.apis).filter((a) => a.api === api);
  const left = asks.reduce((n, a) => n + a.left, 0);
  return left >= times ? 'In the replay the page did not ask this' : undefined;
}
export const NO_ANSWERS = (report) =>
  `The replay got no recorded answers: ${report?.why ?? 'this browser cannot replay'}`;

// A changed run is also given recorded results that may belong to another input: what was encrypted, a cookie, a
// drawing. So it runs again and the browser works these out, once with the change and once with nothing changed. Where
// the second gives what was recorded, the first is right. Where it does not, as with a key that is made anew each
// time, a field that stayed the same is not known. Gives { sent, plain, changed, results, unsure, missing }: what the
// page sends with the change, the two runs to compare, the results, and the fields that are not known, or null for all
// of them.
// `limit`: how many replays may run in all.
export async function workedOut(again, asks, plain, changed, visit, { step = () => {}, limit = MOST } = {}) {
  const change = { api: changed.change.api, call: asks.call };
  const results = [];
  const recorded = asReplayed(visit, plain.sent);
  let runs = { plain, changed };
  const as = (unsure, missing) => ({ sent: changed.sent, ...runs, results, unsure, missing });
  if (!plain.inputs || !changed.inputs) return as(null, 'The replay was not recorded');
  for (let used = 2; ; used += 2) {
    // What the browser answered by itself is not found again, but it can lead to more.
    const found = readBack(runs.plain.inputs, runs.changed.inputs, change);
    if (!found.length) break;
    results.push(...found);
    if (used + 2 > limit) return as(null, `It takes 2 more replays, and the limit is ${limit}`);
    step(used, used + 2, 'Replaying with nothing changed, without recorded results');
    const other = await again(null, null, results);
    step(used + 1, used + 2, 'Replaying the change without recorded results');
    const real = await again(asks, null, results);
    const failed = [other, real].find((r) => !r.report?.able || !r.inputs);
    if (failed) return as(null, NO_ANSWERS(failed.report));
    runs = { plain: other, changed: real };
  }
  if (!results.length) return as([]);
  const sent = { ...changed.sent };
  const unsure = [];
  for (const f of new Set([recorded, changed.sent, runs.plain.sent, runs.changed.sent].flatMap(Object.keys))) {
    if (runs.plain.sent[f] !== recorded[f]) {
      if (changed.sent[f] === recorded[f]) unsure.push(f);
    } else if (Object.hasOwn(runs.changed.sent, f)) sent[f] = runs.changed.sent[f];
    else delete sent[f];
  }
  return { ...as(unsure), sent };
}
// With nothing changed, with the change, and then three times both without recorded results.
export const MOST = 8;

// Replays a session as it was and with the change: { change, plain, changed, out }, the first three as above and the
// last from workedOut(). `why` instead of the last three says that nothing can be concluded.
// `replays` is how many it took.
function bothWays(store, id, { replays: limit = MOST, ...asks }, { step = () => {}, ...options }) {
  return replaying(store, id, options, async (one, recorded) => {
    let replays = 0;
    const again = (...args) => {
      replays++;
      return one(...args);
    };
    const { tape: _, ...change } = changeTape(recorded, asks); // So that a wrong name is told before anything runs
    step(0, 2, 'Replaying with nothing changed');
    const plain = await again();
    step(1, 2, `Replaying with another ${change.api}`);
    const changed = await again(asks);
    const why = plain.report?.able ? useless(changed) : NO_ANSWERS(plain.report);
    if (why) return { change, why, replays };
    const out = await workedOut(again, asks, plain, changed, sentIn(store, id), { step, limit });
    step(replays, replays, 'Comparing');
    return { change, plain, changed, out, replays };
  });
}

export const OFFLINE =
  'Offline: no server saw any of this, and their answers are the recorded ones, also to a request with other contents.';
export const names = (list) => ({
  total: list.length,
  items: list.slice(0, SHOWN).map((name) => fromPage('request', { name })),
});

const BECAUSE = {
  input: 'the page put something else in than in the recording',
  hidden: 'the recording does not hold everything that goes in',
};
// As an answer: the fields that cannot be told, and the results that are to blame.
export function notKnown({ results, missing }, fields) {
  if (!fields?.length && !missing) return undefined;
  const rows = [...results].sort((a, b) => (a.because === b.because ? 0 : a.because === 'input' ? -1 : 1));
  return {
    not_known: {
      ...names(fields ?? []),
      ...(missing && { missing: `No field that stayed the same is certain. ${missing}` }),
      results: {
        total: rows.reduce((n, r) => n + r.count, 0),
        items: rows.slice(0, SHOWN).map((r) => ({
          api: spokenName(r.api),
          call: r.call + 1,
          times: r.count,
          page: r.page,
          because: BECAUSE[r.because],
          ...(r.who && { place: placeOf(r.who) }),
        })),
      },
      note: 'These fields are as in the recording, but that says nothing. They hold results that a replay gives back from the recording, and worked out anew these are other ones even with nothing changed. A key that a page makes is new each time.',
    },
  };
}
const placeOf = (who) => fromPage('script', { name: who.fn, url: who.url, line: who.line, column: who.column });

export async function experiment(store, id, { api, value, page, call, replays: limit, ...expected }, options = {}) {
  if (/^(contains|lacks)$/.test(expected.expect) && !expected.text) throw new Error('Say which text');
  const asks = { api, value, page, call, replays: limit };
  const { change, why, plain, out, replays } = await bothWays(store, id, asks, options);
  if (why) return { result: 'undecided', why, change, replays };
  const recorded = [sentIn(store, id), plain.sent];
  const {
    changed: fieldsChanged = [],
    unsure = [],
    missed,
    ...verdict
  } = judge(recorded, out.sent, expected, out.unsure);
  return {
    ...verdict,
    change,
    changed: names(fieldsChanged),
    ...notKnown(out, unsure),
    ...notCompared(missed),
    control: {
      same: !leftNote(plain.report),
      note: leftNote(plain.report)
        ? `Even with nothing changed ${leftNote(plain.report)}`
        : 'With nothing changed all recorded answers were given again',
    },
    replays,
    note: `${OFFLINE} The test shows what follows from this one answer in this one recording.`,
  };
}

// What came out differently: names of fields, APIs asked more or less often, and where the page first took another
// way. `unsure` as for judge(); of these come back those that are told.
export function outcome(recorded, plain, changed, unsure = []) {
  const { before, after, missed } = toCompare([recorded, plain.sent], changed.sent);
  const all = comparable(before, after, unsure);
  const moves = all.filter((f) => before[0][f] !== before[1][f]);
  const differs = all.filter((f) => !moves.includes(f) && after[f] !== before[0][f]);
  const has = (run, f) => Object.hasOwn(run, f);
  const values = all.filter((f) => isValue(f) && has(before[0], f));
  const apis = [...new Set([...plain.asked.keys(), ...changed.asked.keys()])]
    .map((name) => ({ api: spokenName(name), before: plain.asked.get(name) ?? 0, after: changed.asked.get(name) ?? 0 }))
    .filter((a) => a.before !== a.after)
    .sort((a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before));
  // It asked something the recorded one did not ask there.
  const first = changed.report.first;
  return {
    changed: differs.filter((f) => has(before[0], f) && has(after, f)),
    added: differs.filter((f) => !has(before[0], f)),
    gone: differs.filter((f) => !has(after, f)),
    moves,
    missed,
    fields: values.length,
    compared: values.filter((f) => !moves.includes(f)).length,
    unsure: unsure?.filter((f) => all.includes(f) && !moves.includes(f)),
    apis,
    parted: first?.who && !plain.report.first ? first : undefined,
  };
}
export const partedAt = ({ api, call, who }) => ({
  api: spokenName(api),
  call: call + 1,
  place: placeOf(who),
});

// Everything that comes out differently when one answer does, without a claim to test.
export async function whatIf(store, id, asks, options = {}) {
  const { change, why, plain, changed, out: real, replays } = await bothWays(store, id, asks, options);
  if (why) return { change, why, replays };
  // The place where it took another way is that of the first run: later ones part where an answer was left out.
  const before = { ...plain, asked: real.plain.asked };
  const out = outcome(
    sentIn(store, id),
    before,
    { ...changed, sent: real.sent, asked: real.changed.asked },
    real.unsure,
  );
  return {
    change,
    changed: names(out.changed),
    added: names(out.added),
    gone: names(out.gone),
    ...notKnown(real, out.unsure),
    ...notCompared(out.missed),
    moves_by_itself: out.moves.length,
    readings: { total: out.apis.length, items: out.apis.slice(0, SHOWN) },
    ...(out.parted && { parted: partedAt(out.parted) }),
    replays,
    note: `${OFFLINE} Fields that differ between two runs with nothing changed are only counted, in moves_by_itself.`,
  };
}

// Another answer of the same sort, for finding out whether it matters at all. undefined for answers that are objects.
function anotherValue({ kind, text, number }) {
  if (isNumber(kind)) return String(Number(number ?? 0) + 1);
  if (kind === ANSWER.true) return 'false';
  if (kind === ANSWER.false) return 'true';
  if (!isText(kind)) return undefined;
  const now = text.toString(kind === ANSWER.utf16 ? 'utf16le' : 'latin1');
  return now.length > LONG ? undefined : `${now}x`;
}
const LONG = 2000;

// Whether each of these APIs matters to what a page sends: one replay with nothing changed, and one for each with
// another
// answer to every call. Gives [{ api, told, changed, gone, added, readings, parted, open }] or `why` for those that say
// nothing. `open`: how many recorded results were given although their input was another one.
export function tryAnswers(store, id, apis, { step = () => {}, ...options } = {}) {
  return replaying(store, id, options, async (again, recorded) => {
    const realms = readTapes(recorded);
    const all = realms.flatMap((r) => [...r.apis]);
    const runsOf = (api) => all.filter(([name]) => plainName(name) === plainName(api)).flatMap(([, runs]) => runs);
    step(0, apis.length + 1, 'Replaying with nothing changed');
    const plain = await again();
    if (!plain.report?.able) throw new Error(NO_ANSWERS(plain.report));
    const out = [];
    for (const [n, api] of apis.entries()) {
      step(n + 1, apis.length + 1, `Replaying with another ${api}`);
      const told = runsOf(api)
        .map(anotherValue)
        .find((v) => v !== undefined);
      if (told === undefined) {
        out.push({ api, why: 'Its answers are neither numbers, short texts, true nor false' });
        continue;
      }
      out.push({ api, told, ...(await tried(store, id, again, plain, { api, value: told })) });
    }
    return out;
  });
}
async function tried(store, id, again, plain, asks) {
  try {
    const changed = await again(asks);
    const why = useless(changed);
    if (why) return { why };
    const {
      moves,
      apis,
      parted,
      unsure: _,
      fields: _all,
      compared: _steady,
      ...fieldsOut
    } = outcome(sentIn(store, id), plain, changed);
    const change = { api: changed.change.api };
    const results = plain.inputs && changed.inputs ? readBack(plain.inputs, changed.inputs, change) : [];
    const open = results.filter((r) => r.because === 'input').reduce((n, r) => n + r.count, 0);
    return { ...fieldsOut, moves: moves.length, readings: apis.length, parted: parted && partedAt(parted), open };
  } catch (e) {
    return { why: e.message }; // Such as answers of several sorts
  }
}
