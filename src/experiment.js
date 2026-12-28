// "If the page had read something else here, then this would follow." Runs a recorded page again offline with one answer changed, next to a
// run with nothing changed, and says whether what was expected came true. The expectation is stated first, so it cannot be fitted to what
// happened. Both runs live in a store of their own that is removed afterwards: what a page packs for a changed answer is not kept.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ANSWER } from './answers.js';
import { capture } from './capture.js';
import { fields } from './diff.js';
import { tapeOf } from './replay.js';
import { Store } from './store.js';
import { makeTapes, readTapes } from './tape.js';
import { fromPage } from './untrusted.js';

export const EXPECT = ['changes', 'same', 'contains', 'lacks'];
const SHOWN = 30;

const plainName = (api) =>
  api
    .toLowerCase()
    .replace('.get ', '.')
    .replace(/^window\./, '');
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

export function changeTape(tape, { api, value }) {
  const realms = readTapes(tape);
  const names = [...new Set(realms.flatMap((r) => [...r.apis.keys()]))];
  const wanted = names.filter((n) => plainName(n) === plainName(api));
  if (!wanted.length) {
    const near = names.filter((n) => plainName(n).includes(plainName(api).split('.').at(-1))).slice(0, 8);
    throw new Error(`The page never asked ${api}${near.length ? `; it asked ${near.join(', ')}` : ''}`);
  }
  let times = 0;
  const changed = makeTapes(realms, (run) => {
    if (!wanted.includes(run.api)) return run;
    const next = otherAnswer(run, value);
    if (!next)
      throw new Error(
        `${run.api} gave another sort of answer than "${value}"; only numbers, texts, true and false can be changed`,
      );
    times += run.count;
    return next;
  });
  return { tape: changed, api: wanted[0], times };
}

// What the page sent in one run: field -> value. Headers are the browser's, not the page's.
const sentIn = (store, id) =>
  Object.fromEntries(Object.entries(fields(store, id)).filter(([f]) => !/ (status|header\.\S+)$/.test(f)));

// `before` are the recorded visit and the run with nothing changed: what differs between those moves by itself.
export function judge(before, after, { expect, where = '', text }) {
  const names = [...new Set([...before, after].flatMap(Object.keys))].filter((f) => f.includes(where));
  if (!names.length)
    return { result: 'undecided', why: `Nothing the page sent has "${where}" in its address or field name` };
  const steady = names.filter((f) => before.every((run) => run[f] === before[0][f]));
  const changed = steady.filter((f) => after[f] !== before[0][f]);
  const counts = { fields: names.length, moves_by_itself: names.length - steady.length, changed };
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
    // Something hashed together with a random number looks different every time, whether the change reached it or not.
    if (counts.moves_by_itself)
      return {
        result: 'undecided',
        why: 'No steady field changed, but others move by themselves and could hide it',
        ...counts,
      };
    return verdict(expect === 'same', 'No field became different');
  }
  const has = (run) => names.some((f) => run[f]?.includes(text));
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

export async function experiment(store, id, { api, value, ...expected }, { step = () => {}, ...options } = {}) {
  if (/^(contains|lacks)$/.test(expected.expect) && !expected.text) throw new Error('Say which text');
  const source = store.instance(id);
  const config = tapeOf(store, source);
  if (!config.tape || !config.exact)
    throw new Error(
      `Session ${id} does not hold every answer its page was given, so nothing in it can be changed. Capture it with the C1 browser`,
    );
  const { tape, ...what } = changeTape(store.get(config.tape), { api, value });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-run-'));
  const room = new Store(dir);
  try {
    const same = store.copyInstance(id, room);
    const other = store.copyInstance(id, room);
    room.update('instances', other, { config: JSON.stringify({ ...config, tape: room.put(tape) }) });
    const run = async (from) => {
      const made = await capture(room, source.url, { headless: true, ...options, replay: room.instance(from) });
      return { sent: sentIn(room, made), report: JSON.parse(room.instance(made).config).replay };
    };
    step(0, 2, 'Replaying with nothing changed');
    const plain = await run(same);
    step(1, 2, `Replaying with another ${what.api}`);
    const changed = await run(other);
    step(2, 2, 'Comparing');
    const change = { api: what.api, times: what.times };
    const unable = [plain, changed].find((r) => !r.report?.able);
    if (unable)
      return {
        result: 'undecided',
        why: `The replay got no recorded answers: ${unable.report?.why ?? 'this browser cannot replay'}`,
        change,
      };
    const left = changed.report.pages
      .flatMap((p) => p.apis)
      .filter((a) => a.api === what.api)
      .reduce((n, a) => n + a.left, 0);
    if (left >= what.times) return { result: 'undecided', why: 'In the replay the page did not ask this', change };
    const { changed: names = [], ...verdict } = judge([sentIn(store, id), plain.sent], changed.sent, expected);
    return {
      ...verdict,
      change,
      changed: { total: names.length, items: names.slice(0, SHOWN).map((name) => fromPage('request', { name })) },
      control: {
        same: plain.report.same,
        note: plain.report.same
          ? 'With nothing changed the page was told exactly what it was told before'
          : 'Even with nothing changed the replay differed a little from the recording',
      },
      note: 'Offline: no server saw any of this. The test shows what follows from this one answer in this one recording.',
    };
  } finally {
    room.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
