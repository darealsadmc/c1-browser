// Hundreds of thousands of events are looked through at every letter that somebody types, and most of them say the same
// but for their value: the same call from the same line. What they have in common is put together once for all of them,
// when they come. A view then counts the groups and not the events.
import { callsOf } from './counts.js';
import { givenNames } from './names.js';
import { reading } from './format.js';

const placeIn = (who) =>
  who ? `${who.script}\0${who.fn}\0${who.url}\0${who.inline}\0${who.range?.[0]}\0${who.line}:${who.column}` : '';
const doneBy = (i) => `${i.kind}\0${i.name}\0${i.how}`;
const keyOf = (i) =>
  `${doneBy(i)}\0${i.url}\0${i.method}\0${i.removes}\0${i.group}\0${i.domain}\0${i.pid}\0${i.worker}\0${placeIn(i.who)}`;

let areReplaced = false;
let names = givenNames();
let byKey = new Map(); // Of keyOf() -> its group
let bySite = new Map(); // The same call from the same place -> a number
let byApi = new Map(); // Name -> { name, answers: value -> answer }
let events = []; // By number: the event as it was looked at,
let known = []; // its group
let given = []; // and its answer
let round = 0; // Of counting answers

/**
 * Forgets the events of before. `areReplaced`: an event that changes becomes another object, as in the page, so what it
 * says need not be looked at again.
 */
export function forgetEvents(more = {}) {
  ({ areReplaced = areReplaced } = more);
  names = givenNames();
  byKey = new Map();
  bySite = new Map();
  byApi = new Map();
  events = [];
  known = [];
  given = [];
}

const siteOf = ({ who, ...i }) => `${doneBy(i)}\0${who?.script}\0${who?.line}:${who?.column}`;
function groupFor(i) {
  const key = keyOf(i);
  let group = byKey.get(key);
  if (!group) {
    const site = siteOf(i);
    if (!bySite.has(site)) bySite.set(site, bySite.size);
    byKey.set(key, (group = { number: byKey.size, site: bySite.get(site), sample: i, said: undefined }));
  }
  return group;
}
function answerFor(i) {
  if (i.kind !== 'take' || i.value === undefined) return undefined;
  const name = reading(i);
  if (!byApi.has(name)) byApi.set(name, { name, answers: new Map(), round: 0, different: 0 });
  const api = byApi.get(name);
  if (!api.answers.has(i.value)) api.answers.set(i.value, { api, round: 0, long: 0, digests: undefined });
  return api.answers.get(i.value);
}
function know(i) {
  events[i.id] = i;
  known[i.id] = groupFor(i);
  given[i.id] = answerFor(i);
}
const isKnown = (i) => areReplaced && events[i.id] === i;

/**
 * What an event has in common with others: { number, site, sample, said }. The numbers go from 0 on, `site` is the same
 * number for the same call from the same place, `sample` is one of these events, and `said` is for word-search.js.
 */
export function groupOf(i) {
  if (isKnown(i)) return known[i.id];
  if (!areReplaced || i.id === undefined) return groupFor(i);
  know(i);
  return known[i.id];
}
/** Another object as soon as the numbers of groups begin again: after a name was given, and for another recording. */
export function groupsNow() {
  if (names !== givenNames()) forgetEvents();
  return byKey;
}
/** Does the work for events that just came, so that the first letter somebody types has not to wait for it. */
export function knowEvents(items) {
  if (areReplaced) items.forEach(know);
}

/**
 * Counts events by their group: { groups, rest }. A group: { of, first, last, at, n, calls, times, ms }, in the order
 * in which they came, where `at` is the place of the last one, `times` the sum of their `count` and `ms` their time.
 * `rest` has the events of each kind of which there are few: all but calls and runs.
 */
export function tally(items) {
  groupsNow();
  const byNumber = [];
  const groups = [];
  const rest = {};
  for (let at = 0; at < items.length; at++) {
    const i = items[at];
    const of = groupOf(i);
    let group = byNumber[of.number];
    if (!group) {
      group = { of, first: i, last: i, at, n: 0, calls: 0, times: 0, ms: 0 };
      byNumber[of.number] = group;
      groups.push(group);
    }
    group.last = i;
    group.at = at;
    group.n++;
    group.calls += callsOf(i);
    group.times += i.count ?? 1;
    group.ms += i.ms ?? 0;
    if (i.kind !== 'take' && i.kind !== 'run') (rest[i.kind] ??= []).push(i);
  }
  return { groups, rest };
}

/** Name of an API -> how many answers were different, as differentIn() counts them. */
export function differentAnswers(items) {
  groupsNow();
  round++;
  const apis = new Map();
  for (const i of items) {
    const answer = isKnown(i) ? given[i.id] : answerFor(i);
    if (!answer) continue;
    const { api } = answer;
    if (api.round !== round) {
      Object.assign(api, { round, different: 0 });
      apis.set(api.name, api);
    }
    if (answer.round !== round) {
      Object.assign(answer, { round, long: 0 });
      api.different++;
    }
    if (!i.digest) continue;
    answer.digests ??= new Map();
    if (answer.digests.get(i.digest) === round) continue;
    answer.digests.set(i.digest, round);
    if (++answer.long > 1) api.different++;
  }
  return new Map([...apis].map(([name, { different }]) => [name, different]));
}
