// Precise questions about one recording: what first had a value, which code used an API, and what happened between two
// moments. The first two are searches (occurrences.js) whose answers are put in order.
import { countedOnly, couldHide } from './blind-spots.js';
import { callsIn } from './counts.js';
import { hitOf, pageOption, scriptHit, unsearched } from './find.js';
import { isSure } from './flows.js';
import { gapsOf, heading, itemLine, limited, pageNumber } from './follow.js';
import { occurrences } from './occurrences.js';
import { by, place, step } from './overview.js';
import { both } from './untrusted.js';
import { Wanted } from './wanted.js';
import { inOrder, momentsOf, wayOf } from './ways.js';
import { differentValues } from './whole-values.js';

const SHOWN = 10;

// What it means that a place had the text. The ways it can come to the page are first; everything else is use of it.
const CAME = {
  packed: 'A function of the browser made it out of what the page gave it.',
  read: 'A browser API gave it to the page.',
  server: 'It came with the answer of a server.',
  message: 'It came with a message from another window, frame, worker or connection.',
  module: 'It came out of a WASM module.',
};
const USED =
  'It was used before anything recorded had given it to the page. Its own code made it, or what gave it was not recorded.';

function rowOf(opened, { item, at, hits }, secret) {
  const way = wayOf(item, hits);
  return itemLine(opened, item, {
    seen_ms: Math.round(at - opened.started),
    part: way === 'packed' ? 'made' : way ? 'came in' : 'used',
    found_in: hits.slice(0, SHOWN).map((h) => hitOf(item, h, secret)),
  });
}

export async function first(opened, { text, exact, bytes, page, limit = SHOWN }, secret) {
  if (!text) throw new Error('This question needs a text');
  const wanted = await new Wanted(text, exact, bytes ? 'bytes' : 'text').prepare();
  const all = await occurrences(opened.session, wanted, { addresses: true, ...pageOption(opened, page) });
  const moments = momentsOf(all.filter((o) => o.item)).sort(inOrder);
  const code = all.filter((o) => o.script && (!moments.length || o.at <= moments[0].at));
  const [start, ...later] = moments;
  const way = start && wayOf(start.item, start.hits);
  const missed = unsearched(opened);
  return {
    ...heading(opened),
    sure: isSure(text),
    note: isSure(text)
      ? 'The text is too long to be the same by accident.'
      : 'The text is short, so this can be an accident.',
    ...(start
      ? { answer: way ? CAME[way] : USED, first: rowOf(opened, start, secret), because: start.item.why.map(step) }
      : {
          answer: 'No value in this recording holds it.',
          could_hide: couldHide(opened.session, { ...pageOption(opened, page), text }),
        }),
    ...(code.length && {
      in_code_before: limited(
        code.slice(0, limit).map((o) => scriptHit(opened, o)),
        limit,
        code.length,
      ),
    }),
    ...(later.length && {
      then: limited(
        later.slice(0, limit).map((m) => rowOf(opened, m, secret)),
        limit,
        later.length,
      ),
    }),
    ...(missed.length && { not_searched: missed }),
    gaps: gapsOf(opened),
  };
}

const functionOf = ({ who }) => JSON.stringify([who?.url, who?.fn, who?.range ?? [who?.line, who?.column]]);

function readerRow(opened, items) {
  const [one] = items;
  const different = differentValues(opened.session, items);
  const rest = {
    readings: [...new Set(items.map((i) => i.name))],
    at_least: callsIn(items),
    ...(different && { different_values: different }),
    event: opened.eventOf(one),
    ...(items.length > 1 && { last_event: opened.eventOf(items.at(-1)) }),
    page: pageNumber(opened, one.page),
    ...(one.world && { extension: one.world }),
  };
  return both({ who: place(one.who), ...rest }, { who: by(one.who), ...rest });
}

export async function readers(opened, { text, exact, page, limit = SHOWN }) {
  if (!text) throw new Error('This question needs the name of an API, or part of it');
  const wanted = new Wanted(text, exact);
  const pageOnly = pageOption(opened, page);
  const used = opened.session.items
    .filter((i) => i.kind === 'take' && (!pageOnly.page || i.page === pageOnly.page) && wanted.placesIn(i.name).count)
    .sort((a, b) => inOrder({ at: a.at, item: a }, { at: b.at, item: b }));
  const functions = [...Map.groupBy(used, functionOf).values()].sort((a, b) => callsIn(b) - callsIn(a));
  // The code can name what it never came to, or use an object of its own that happens to be called the same.
  const seen = new Set(used.map((i) => i.who?.script));
  const word = new Wanted(text.split('.').at(-1), exact);
  await word.prepare();
  const named = await occurrences(opened.session, word, { ...pageOnly, groups: ['code'] });
  const unused = named.filter((o) => !seen.has(o.script.id));
  const counted = countedOnly(opened.session, { ...pageOnly, isNamed: (api) => wanted.placesIn(api).count > 0 });
  return {
    ...heading(opened),
    functions: limited(
      functions.slice(0, limit).map((items) => readerRow(opened, items)),
      limit,
      functions.length,
    ),
    // Who made these calls is not known.
    ...(counted.length && { only_counted: counted.slice(0, limit) }),
    ...(!functions.length && { could_hide: couldHide(opened.session, { ...pageOnly, kind: 'take', text }) }),
    ...(unused.length && {
      only_named_in: limited(
        unused.slice(0, limit).map((o) => scriptHit(opened, o)),
        limit,
        unused.length,
      ),
      note: 'Code under only_named_in holds the name, but was not seen using it: it may not have run that far, or mean something else.',
    }),
    gaps: gapsOf(opened),
  };
}

function momentOf(opened, name, event, ms) {
  if ((event === undefined) === (ms === undefined)) throw new Error(`Give either ${name} or ${name}_ms`);
  return event === undefined ? opened.started + ms : opened.momentOf(event).at;
}

export function between(opened, { from, to, from_ms: fromMs, to_ms: toMs, page, limit = 50 }) {
  const [begin, end] = [momentOf(opened, 'from', from, fromMs), momentOf(opened, 'to', to, toMs)].sort((a, b) => a - b);
  const pageOnly = pageOption(opened, page).page;
  const items = opened.session.items.filter((i) => !i.own && (!pageOnly || i.page === pageOnly));
  const inside = (at) => at >= begin && at <= end;
  const happened = items
    .filter((i) => inside(i.at))
    .map((item) => ({ at: item.at, item }))
    .sort(inOrder);
  const answered = items.filter((i) => i.kind === 'send' && i.at < begin && i.took && inside(i.at + i.took));
  const totals = {};
  for (const { item } of happened) totals[item.kind] = (totals[item.kind] ?? 0) + 1;
  const line = (item) => itemLine(opened, item);
  return {
    ...heading(opened),
    ms: Math.round(begin - opened.started),
    length: Math.round((end - begin) * 10) / 10,
    totals,
    events: limited(
      happened.slice(0, limit).map((h) => line(h.item)),
      limit,
      happened.length,
    ),
    // Asked for earlier, but what it brought came in this time.
    ...(answered.length && { answers_came: limited(answered.slice(0, limit).map(line), limit, answered.length) }),
    note: 'ms counts from the start of the recording, length is the time in between. Something that lasted is listed where it began.',
    gaps: gapsOf(opened),
  };
}

export const QUESTIONS = { first, readers, between };
export const ask = (opened, { question, ...o }, secret) => QUESTIONS[question](opened, o, secret);
