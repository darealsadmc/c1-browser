// What check_code answers about the payloads it ran the code on. src/code-check.js has judged them.
import { notCompared } from './code-check.js';
import { fromPage } from './untrusted.js';

const FAILED = 10;
const LONG = 600;

const cut = (text) => (text.length > LONG ? `${text.slice(0, LONG)}... (${text.length} characters)` : text);
const shown = (json) => cut(json.replaceAll('\\u0000bytes', 'bytes'));
export const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
export const refOf = ({ recording, event, request }) => ({ recording, ...(event ? { event } : { request }) });
const sizeOf = ({ input }) => JSON.stringify(input).length;

const said = ({ said: words, at, recorded, gave, lengths, field, ...rest }) => ({
  ...rest,
  ...(words && { data: fromPage('value', { error: words }) }),
  ...(field !== undefined && { data: fromPage('value', { field }) }),
  ...(at !== undefined && {
    parts_at: at,
    lengths,
    first: fromPage('value', { text: recorded }),
    second: fromPage('value', { text: gave }),
  }),
});

// The checks in their order, and what it means to pass one.
const CHECKED = {
  runs: 'It ran without an error and within its steps',
  same_each_time: 'It gives the same when it is called again, alone and in another order',
  opens_it: 'The payload does not stand in the result as it was',
  there_and_back: 'encode gives exactly the recorded payload',
  own_check: 'Its own check(value) said true',
  same_fields: 'It has the fields it had when it was kept',
};

function outcome({ found, good, bad, unsure, proofs }) {
  if (bad.length) return { result: 'fail', why: `${bad.length} of ${found.length} payloads fail` };
  if (unsure.length) {
    const why = `${plural(unsure.length, 'payload')} could not be judged. ${unsure[0].wrong.undecided}`;
    return { result: 'undecided', why };
  }
  if (proofs.length) return { result: 'pass', why: `${plural(good.length, 'payload')} checked, all right` };
  const why = 'It runs, but nothing shows that the result is right. Add encode(value), or check(value)';
  return { result: 'undecided', why };
}

const failure = (f) => ({
  ...refOf(f),
  ...said(f.wrong),
  payload: fromPage('body', { text: shown(JSON.stringify(f.input)) }),
});

const bySize = (list) => list.toSorted((a, b) => sizeOf(a) - sizeOf(b));
/** The payloads that fail, the smallest first. */
export const failuresOf = (found) => bySize(found.filter((f) => f.wrong?.check));

/**
 * `found` are the payloads with `answers` and what is `wrong`, `has` the functions of the code, `seen` what
 * seenBefore() says about the payloads of the recording that was named.
 */
export function answerOf(found, { has, rules, seen }) {
  const good = found.filter((f) => !f.wrong);
  const bad = failuresOf(found);
  const [smallest, ...others] = bad;
  const unsure = found.filter((f) => f.wrong?.undecided);
  const proofs = [
    has.includes('encode') && CHECKED.there_and_back,
    seen.length > 0 &&
      seen.every((s) => s.whole) &&
      'The page itself had the whole decoded text before, in the recording you named',
    has.includes('check') && 'Your own check(value) said true. Nobody else has looked at that rule',
  ].filter(Boolean);
  const isAsked = { there_and_back: has.includes('encode'), own_check: has.includes('check'), same_fields: !!rules };
  const open = rules && notCompared(rules);
  const noteOf = (check, note) => (check === 'same_fields' && open ? `${note}; ${open}` : note);
  const [example] = bySize(good);
  const sum = (key) => seen.reduce((n, s) => n + s[key], 0);
  const end = outcome({ found, good, bad, unsure, proofs });
  return {
    ...end,
    passed: good.length,
    total: found.length,
    checks: Object.entries(CHECKED)
      .filter(([check]) => isAsked[check] ?? true)
      .map(([check, note]) => ({
        check,
        note: noteOf(check, note),
        failed: bad.filter((f) => f.wrong.check === check).length,
      }))
      .map(({ note, ...c }) => (c.failed || (c.check === 'same_fields' && open) ? { ...c, note } : c)),
    ...(end.result === 'pass' && { rests_on: proofs }),
    ...(seen.length && { texts_seen_before: { found: sum('found'), of: sum('of') } }),
    steps: Math.max(...found.map((f) => f.answers.first?.steps ?? 0)),
    ...(smallest && { smallest: failure(smallest) }),
    ...(others.length && {
      others: others.slice(0, FAILED).map((f) => ({ ...refOf(f), check: f.wrong.check, why: f.wrong.why })),
    }),
    ...(example && {
      example: { ...refOf(example), decoded: fromPage('value', { value: shown(example.answers.first.value) }) },
    }),
  };
}
