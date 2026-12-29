// Runs a recorded page again offline with another text in the place of one of its scripts, and compares what the page
// sends with the recording. That shows on the whole page whether readable or changed code still does the same.
import { spokenName } from './answers.js';
import { NO_ANSWERS, OFFLINE, missedNote, names, notCompared, outcome, partedAt, replaying } from './experiment.js';
import { withoutNonce } from './order.js';
import { checkSyntax, otherSpacing, putInPlace } from './own-script.js';
import { readBack } from './read-back.js';
import { isAnyMissed, sentIn } from './sent-fields.js';
import { makeTapes, readTapes } from './tape.js';

const SHOWN = 30;

// Recorded answers are given by line, and in other code every line is another one. So they are only given in their
// order here, and starts of code that name a line of this script are not waited for.
function withoutPlaces(url) {
  return (store) => (tape, config) => {
    const from = ` from ${withoutNonce(url)}:`;
    const threads = config.order ? JSON.parse(store.get(config.order)) : [];
    const kept = threads.map((t) => ({ ...t, turns: t.turns.filter(([what]) => !what.includes(from)) }));
    const realms = readTapes(tape).map((realm, n) => {
      const [process, stream] = config.realms?.[n] ?? [];
      return { ...realm, process, stream, ...(config.realms && threads.length ? { order: undefined } : {}) };
    });
    return makeTapes(realms, ({ place: _, ...run }) => run, kept);
  };
}

/** `script` is its number in the store. `code` is the text to run, or a function that is given the recorded one. */
export async function tryScript(store, id, script, code, { step = () => {}, ...options } = {}) {
  const [row] = store.all('SELECT * FROM scripts WHERE id=? AND instance=?', script, id);
  if (!row) throw new Error(`Session ${id} has no script ${script}`);
  if (row.kind === 'wasm') throw new Error('This is a WASM module, and only JavaScript can be put in place');
  const old = store.get(row.hash).toString();
  const text = typeof code === 'function' ? await code(old) : code;
  checkSyntax(text);
  let put;
  const place = (own) => (room, from) => {
    put = putInPlace(room, from, row, own);
  };
  const tape = withoutPlaces(row.url)(store);
  return replaying(store, id, { ...options, tape }, async (again) => {
    step(0, 3, 'Replaying with the recorded script');
    const plain = await again();
    if (!plain.report?.able) return { result: 'undecided', why: NO_ANSWERS(plain.report) };
    step(1, 3, 'Replaying with the other script');
    const changed = await again(null, place(text));
    const about = { where: put.where, times: put.times, digests: put.digests };
    if (!changed.scripts.has(put.text)) {
      const why = plain.scripts.has(old)
        ? 'The browser never ran the other script, although the recorded one ran in the same place'
        : 'The script did not run in the replay, neither the recorded nor the other one';
      return { result: 'undecided', why, ...about };
    }
    const recorded = sentIn(store, id);
    const out = outcome(recorded, plain, changed);
    const verdict = judged(out, otherInputs(plain, changed));
    if (verdict.result !== 'different') return { ...verdict, ...about, ...out };
    step(2, 3, 'Replaying the recorded script with other line breaks');
    return { ...verdict, ...about, ...out, reads_itself: await readsItself(old) };
    async function readsItself(source) {
      const spaced = otherSpacing(source);
      if (spaced === source) return undefined;
      const again2 = await again(null, place(spaced));
      if (!again2.scripts.has(put.text)) return undefined;
      const { result } = judged(outcome(recorded, plain, again2));
      return result === 'undecided' ? undefined : result === 'different';
    }
  });
}

// Recorded results that the other code was given although it put something else in. They would hide that it did.
const otherInputs = (plain, changed) =>
  plain.inputs && changed.inputs ? readBack(plain.inputs, changed.inputs).filter((r) => r.because === 'input') : [];

function judged({ changed, added, gone, missed, fields: all, compared: steady }, inputs = []) {
  const count = { fields: all, compared: steady };
  const odd = changed.length + added.length + gone.length;
  if (odd)
    return {
      result: 'different',
      why: `${odd} fields that are always the same otherwise came out differently`,
      ...count,
    };
  if (isAnyMissed(missed)) return { result: 'undecided', why: `No field became different, but ${missedNote(missed)}`, ...count }; // prettier-ignore
  if (!steady) return { result: 'undecided', why: all ? 'Every field also differs without the change' : 'The page sent nothing that could be compared', ...count }; // prettier-ignore
  if (inputs.length) {
    const apis = [...new Set(inputs.map((r) => spokenName(r.api)))].join(', ');
    return {
      result: 'undecided',
      why: `All ${steady} fields are the same, but the other script put something else into ${apis} and was given the recorded results`,
      ...count,
    };
  }
  return { result: 'same', why: `All ${steady} fields that can be compared are the same`, ...count };
}

/** As an answer: names of fields are of the page, the rest is said here. */
export function told(found) {
  const { result, why, where, times, digests, reads_itself: self } = found;
  const base = {
    result,
    why,
    ...(where && {
      in_place: where === 'address' ? 'in the answer to the request of the script' : 'inside the page',
      places: times,
      ...(digests && { digests_renewed: digests }),
    }),
  };
  if (!found.changed) return { ...base, note: OFFLINE };
  const { apis, parted } = found;
  return {
    ...base,
    fields: found.fields,
    compared: found.compared,
    moves_by_itself: found.moves.length,
    ...notCompared(found.missed),
    ...(found.changed.length && { changed: names(found.changed) }),
    ...(found.added.length && { added: names(found.added) }),
    ...(found.gone.length && { gone: names(found.gone) }),
    ...(apis.length && { readings: { total: apis.length, items: apis.slice(0, SHOWN) } }),
    ...(parted && { parted: partedAt(parted) }),
    ...(self !== undefined && {
      reads_itself: self
        ? 'yes: the recorded script with nothing but other line breaks also gives another result, so the page looks at the text or the lines of its own code'
        : 'no: with nothing but other line breaks the recorded script gives the same as before, so the difference is in what the other code does',
    }),
    note: `${OFFLINE} Recorded answers are given in their order here and not by line, in both runs.`,
  };
}
