// Two runs side by side for an agent, the same rows as the Diff view. Part of the harness in verbs.js.
import { heading, itemLine } from './follow.js';
import { compareRuns, itemsOf, mainRun, runBefore, runsOf } from './run-diff.js';
import { fromPage } from './untrusted.js';

const VALUE = 300; // Letters of a value
const VISITS = 20;
const LOST = 'Records were lost, so a call that is gone or added there may only be missing in the recording.';

function visitAt(name, runs, n) {
  if (!runs.length) throw new Error(`No site was opened in ${name}`);
  const run = n === undefined ? mainRun(runs) : runs[n - 1];
  if (!run) throw new Error(`${name} has ${runs.length} visits`);
  return run;
}
const visitsOf = (opened, runs, chosen) => ({
  ...heading(opened),
  visit: chosen.n,
  visits: runs
    .slice(-VISITS)
    .map(({ n, url, since, events }) => ({ visit: n, url, ms: Math.round(since - opened.started), events })),
  problems: opened.session.problems.length,
});

const asText = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
function short(value, hide) {
  const text = asText(value);
  if (text === undefined) return '(nothing)';
  return hide(text.length > VALUE ? `${text.slice(0, VALUE)}...` : text);
}
const LED = 20; // Letters in front of the place where two long ones part
// Two values that begin alike are shown from where they part. What is hidden is taken out before anything is cut.
function shortPair(pair, hide) {
  const shown = pair.map((v) => short(v, hide));
  if (shown[0] !== shown[1]) return shown;
  const [x, y] = pair.map((v) => hide(asText(v) ?? ''));
  if (x === y) return shown;
  let at = 0;
  while (x[at] === y[at]) at++;
  const from = Math.max(0, at - LED);
  const cut = (text) => `...${text.slice(from, from + VALUE)}${text.length > from + VALUE ? '...' : ''}`;
  return [x, y].map((text) => `from letter ${from + 1}: ${cut(text)}`);
}
function differing(fields, hide) {
  return Object.entries(fields).map(([part, pair]) => {
    const [a, b] = shortPair(pair, hide);
    return { part, values: fromPage('value', { a, b }) };
  });
}
function rowOf([openedA, openedB], { is, lane, a, b, fields, restless }, hide) {
  const [opened, own] = a ? [openedA, a] : [openedB, b];
  return itemLine(opened, own.item, {
    is,
    ...(lane && { thread: fromPage('url', { name: lane }) }),
    ...(own.items.length > 1 && { times: own.items.length }),
    ...(a && b && { event_b: openedB.eventOf(b.item) }),
    ...(restless && { restless }),
    ...(fields && { differs: differing(fields, hide) }),
  });
}

// Told and not counted as a difference: code that gets new names on every visit has other callers every time.
function elsewhereOf([openedA, openedB], all) {
  const [[a, b]] = all;
  return { total: all.length, event: openedA.eventOf(a), event_b: openedB.eventOf(b) };
}

function runDiff([openedA, openedB], { visit, against_visit: againstVisit, only, all, limit, after }, hide) {
  const isOne = openedA === openedB;
  const [runsA, runsB] = [runsOf(openedA.session), runsOf(openedB.session)];
  const runB = visitAt(openedB.name, runsB, againstVisit);
  // In one recording the visit before is a, so that what was added is what is new.
  const runA = isOne && visit === undefined ? runBefore(runsA, runB) : visitAt(openedA.name, runsA, visit);
  if (!runA) throw new Error('This recording has no visit before to the same address: name another recording');
  if (isOne && runA.n === runB.n) throw new Error('These are the same visit');
  const result = compareRuns(
    ...[itemsOf(openedA.session, runA), itemsOf(openedB.session, runB)],
    ...[openedA.session, openedB.session],
  );
  const pair = [openedA, openedB];
  const chosen = result.rows.filter((r) => !only || r.is === only);
  const rows = chosen.filter((r) => all || !r.restless);
  const hidden = chosen.length - rows.length;
  const { value, path } = result.first;
  return {
    a: visitsOf(openedA, runsA, runA),
    ...(isOne ? { b: { visit: runB.n } } : { b: visitsOf(openedB, runsB, runB) }),
    ...(pair.some((o) => o.session.problems.length) && { note: LOST }),
    threads: result.lanes.map(({ name, ...l }) => ({ thread: fromPage('url', { name }), ...l })),
    ...(value && { first_value: rowOf(pair, value, hide) }),
    ...(path && { first_path: rowOf(pair, path, hide) }),
    total: rows.length,
    ...(hidden && {
      left_out: hidden,
      left_out_are:
        'clocks, random numbers, the mouse, headers such as date, and requests that only changed places with calls of other tasks, as timers do; all shows them',
    }),
    ...(result.elsewhere.length && { same_through_other_callers: elsewhereOf(pair, result.elsewhere) }),
    items: rows.slice(after, after + limit).map((r) => rowOf(pair, r, hide)),
    ...(rows.length > after + limit && { more: `after: ${after + limit}` }),
  };
}

export function runDiffVerbs({ int, flag, open, recording, hide }) {
  return {
    trace_diff: {
      about:
        'Lines up two runs of a page, thread by thread, and says where they first differ: first_value is the first call that gave something else, first_path the first call only one run made. Rows are changed (with both values), gone (only in a) and added (only in b). Headers are compared too, and the rules of cookies. Clocks, random numbers, the mouse and headers such as date always differ: they are left out unless all is set, and are never first. A request that was sent before a call in one run and after it in the other is changed, with the part order. same_through_other_callers counts calls that are the same but came from another line or through other functions. Within one recording a is the visit before.',
      args: ['recording', 'against'],
      need: ['recording'],
      props: {
        recording: { ...recording, description: `Run a: ${recording.description}` },
        against: { ...recording, description: 'Run b, given the same way. Default: the same recording' },
        visit: int(
          'Which visit of a, by its number from visits. Default: the last to the address where most happened',
          1,
        ),
        against_visit: int('Which visit of b, the same way', 1),
        only: { type: 'string', enum: ['changed', 'gone', 'added'], description: 'Only such rows' },
        all: flag('Also clocks, random numbers, the mouse and headers such as date'),
        limit: int('Maximum rows, default 30', 1, 300),
        after: int('Leave out this many rows, to read on', 0),
      },
      run({ recording: source, against = source, limit = 30, after = 0, ...o }) {
        const a = open(source);
        return runDiff([a, String(against) === String(source) ? a : open(against)], { limit, after, ...o }, hide);
      },
    },
  };
}
