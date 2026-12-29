// Two recordings side by side: what one page reads, asks for, stores and runs that the other does not. The same site on two days, or two sites.
import { buildNote, sayBuild } from './build.js';
import { callsOf } from './counts.js';
import { md5 } from './digests.js';
import { choosePages } from './pages-of.js';
import { wholeOf } from './run-diff.js';
import { fromPage } from './untrusted.js';

const NOISE = new Set(['Timing', 'Packing', 'Page events', 'Page building', 'Movement and input']); // Their values differ on every visit
const FEW = 3; // Different values that are remembered of one question to an API
const NOTHING = { whole: '', shown: '(nothing)' };
const QUESTIONS = 500; // Different arguments that are remembered of one API

const NOTE = [
  'Event and script numbers belong to the recording they came from.',
  'A page that was open longer or was clicked does more, so compare what is there, not only how much.',
  'Compared are names of APIs, their arguments and values, requests by method and address without the query, cookies and stored names, and the code of scripts by address.',
  `Not compared: bodies, queries, statuses and answers of requests, stored values, messages, how often something happened, arguments and values of ${[...NOISE].join(', ')}, values read from storage and cookies, and code without an address, such as that of eval. trace_diff compares two runs call by call.`,
].join(' ');

const add = (map, key, make) => {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
};
const placeOf = (url) => {
  const u = URL.parse(url);
  return u?.host ? `${u.host}${u.pathname}` : String(url).split(/[?#]/)[0].slice(0, 200);
};

const isCutShort = (kind) => /first part of/.test(kind); // The recording has no more of it

// getParameter(1) and getParameter(2) are two questions, so each has values of its own.
function note(reading, item, whole, kind = '', event) {
  if (!whole) {
    reading.isLost = true; // Without it nobody knows whether the end of a long value is another one
    return;
  }
  const [value, ...args] = whole;
  const asked = JSON.stringify([item.args ?? [], args]);
  if (!reading.answers.has(asked) && reading.answers.size >= QUESTIONS) {
    reading.more = true;
    return;
  }
  const { values } = add(reading.answers, asked, () => ({ values: new Map(), args: item.args, event }));
  if (item.value === undefined || values.size > FEW) return;
  // An object, null and an error are all written with empty bytes, and false as 0. What the event shows has the kind.
  // It does not have the sign of -0, nor how long a value was that the recording holds only the first part of.
  const more = Object.is(value, -0) ? 'negative' : isCutShort(kind) ? kind : '';
  values.set(`${item.value} ${value} ${more}`, {
    whole: String(value),
    shown: more === 'negative' ? '-0' : String(item.value),
    kind,
  });
}

function sideOf(opened, page) {
  const { chosen, items, scripts: ran, leftOut } = choosePages(opened, page);
  const [readings, requests, stores, scripts] = [new Map(), new Map(), new Map(), new Map()];
  for (const i of items) {
    if (i.kind === 'take') {
      const r = add(readings, i.name, () => ({
        count: 0,
        group: i.group,
        answers: new Map(), // Arguments -> { values: Map of { whole, shown }, args, event }
        event: opened.eventOf(i),
      }));
      r.count += callsOf(i);
      note(r, i, wholeOf(opened.session, i), opened.session.raws.get(i.id)?.kind, () => opened.eventOf(i));
    } else if (i.kind === 'send') {
      const r = add(requests, `${i.method ?? 'GET'} ${placeOf(i.url)}`, () => ({
        count: 0,
        sent: 0,
        event: opened.eventOf(i),
      }));
      r.count++;
      r.sent += i.sent ?? 0;
    } else if (i.kind === 'store' && i.name)
      add(stores, i.name, () => ({ count: 0, event: opened.eventOf(i) })).count++;
  }
  for (const s of ran) {
    if (typeof s.source !== 'string' || !/^https?:/.test(s.url ?? '')) continue;
    s.digest ??= md5(new TextEncoder().encode(s.source)).slice(0, 12);
    // Every inline script of a page has the address of the page.
    const { codes } = add(scripts, placeOf(s.url), () => ({ codes: new Map() }));
    if (!codes.has(s.digest)) codes.set(s.digest, { size: s.source.length, script: opened.scriptOf(s).script });
  }
  const sum = (map, of) => [...map.values()].reduce((n, r) => n + of(r), 0);
  return {
    readings,
    requests,
    stores,
    scripts,
    about: {
      recording: opened.name,
      browser: sayBuild(opened.build),
      sites: chosen.map((p) => fromPage('page', { url: p.url })).slice(0, 5),
      totals: {
        reads: sum(readings, (r) => r.count),
        requests: sum(requests, (r) => r.count),
        sent: sum(requests, (r) => r.sent),
        stores: stores.size,
        scripts: scripts.size,
      },
      ...leftOut,
    },
  };
}

// Code at an address of both that only one of them has, side by side in the order in which it came.
function changedCode(a, b) {
  const rows = [];
  for (const [name, { codes }] of a) {
    const others = b.get(name)?.codes;
    if (!others) continue;
    const only = (x, y) => [...x].filter(([digest]) => !y.has(digest)).map(([, code]) => code);
    const [left, right] = [only(codes, others), only(others, codes)];
    for (let n = 0; n < Math.max(left.length, right.length); n++) rows.push({ name, a: left[n], b: right[n] });
  }
  return rows;
}
// Scripts that `b` has at another address: { name, elsewhere, script }
function movedCode(a, b) {
  const places = new Map([...b].flatMap(([name, { codes }]) => [...codes.keys()].map((digest) => [digest, name])));
  return [...a]
    .filter(([name]) => !b.has(name))
    .flatMap(([name, { codes }]) =>
      [...codes].map(([digest, code]) => ({ name, elsewhere: places.get(digest), ...code })),
    )
    .filter((row) => row.elsewhere !== undefined);
}

function lists(a, b, limit, show) {
  const only = (x, y) => {
    const rows = [...x].filter(([name]) => !y.has(name));
    return { total: rows.length, items: rows.slice(0, limit).map(([name, r]) => show(name, r)) };
  };
  return { only_in_a: only(a, b), only_in_b: only(b, a), in_both: [...a.keys()].filter((k) => b.has(k)).length };
}

const SHORT = 120; // Letters of a value
const short = (text) => text.slice(0, SHORT);
const askedOf = ({ args }) => args?.length && { asked: fromPage('value', { value: short(JSON.stringify(args)) }) };

// Two values so that a reader sees how they differ, also when both begin alike.
function sayApart(a, b) {
  const [x, y] = [a, b].map(({ shown }) => short(shown));
  if (x !== y) return [x, y];
  let at = 0;
  while (at < a.whole.length && a.whole[at] === b.whole[at]) at++;
  if (at === a.whole.length && at === b.whole.length) return [a, b].map(({ kind }) => kind || 'whole');
  return [a, b].map(({ whole }) => `from letter ${at + 1}: ${short(whole.slice(at))}`);
}

// Questions to an API that both use, but that only one of them asked: getParameter('vendor') and not 'renderer'.
function otherQuestions(a, b, limit) {
  const only = (x, y) => {
    const rows = [];
    for (const [name, r] of x) {
      const other = y.get(name);
      if (!other || other.more || other.isLost || NOISE.has(r.group)) continue;
      for (const [asked, one] of r.answers) if (!other.answers.has(asked)) rows.push({ name, one });
    }
    const items = rows.slice(0, limit).map(({ name, one }) => ({ api: name, ...askedOf(one), event: one.event() }));
    return { total: rows.length, items };
  };
  return { only_in_a: only(a, b), only_in_b: only(b, a) };
}

// Questions that both asked and that gave something else. `some` have a value in common as well. What gives many values
// in one recording changes by itself, so it is only counted.
function otherValues(a, b, limit) {
  const rows = [];
  let [changing, inPart, isCut, isLost] = [0, 0, false, false];
  for (const [name, r] of a) {
    const other = b.get(name);
    if (!other || NOISE.has(r.group)) continue;
    isCut ||= !!(r.more || other.more);
    isLost ||= !!(r.isLost || other.isLost);
    for (const [asked, one] of r.answers) {
      const two = other.answers.get(asked);
      if (!two) continue;
      const alike = [...one.values].filter(([v]) => two.values.has(v));
      const shared = alike.length;
      if (alike.some(([, { kind }]) => isCutShort(kind))) inPart++;
      if (shared === one.values.size && shared === two.values.size) {
        if (shared <= FEW) continue;
        changing++;
      } else if (one.values.size > FEW || two.values.size > FEW) changing++;
      else rows.push({ name, one, two, shared });
    }
  }
  const only = (x, y) => ([...x.values].find(([v]) => !y.values.has(v)) ?? [...x.values][0])?.[1] ?? NOTHING;
  const notes = [
    isCut && `Of an API only the first ${QUESTIONS} different arguments were compared.`,
    inPart &&
      `Of ${inPart} ${inPart === 1 ? 'question' : 'questions'} an answer counts as the same though only its first part and its length were compared: the recordings hold no more of it.`,
    isLost && 'Calls whose whole value is not kept any more were not compared.',
  ].filter(Boolean);
  return {
    total: rows.length,
    ...(changing && { left_out: changing, left_out_are: `questions with more than ${FEW} values in one recording` }),
    ...(notes.length && { note: notes.join(' ') }),
    items: rows.slice(0, limit).map(({ name, one, two, shared }) => ({
      api: name,
      ...askedOf(one),
      data: fromPage('value', { values: sayApart(only(one, two), only(two, one)) }),
      ...(shared && { some: true }),
      events: [one.event(), two.event()],
    })),
  };
}

export function compareSites(first, second, { page_a: pageA, page_b: pageB, limit = 25 }) {
  const [a, b] = [sideOf(first, pageA), sideOf(second, pageB)];
  const changed = changedCode(a.scripts, b.scripts);
  const moved = movedCode(a.scripts, b.scripts);
  const other = buildNote(first.build ?? {}, second.build ?? {}, ['a', 'b']);
  return {
    ...(other && { other_browser: other }),
    a: a.about,
    b: b.about,
    reads: {
      ...lists(a.readings, b.readings, limit, (name, r) => ({
        api: name,
        group: r.group,
        count: r.count,
        event: r.event,
      })),
      other_values: otherValues(a.readings, b.readings, limit),
      other_questions: otherQuestions(a.readings, b.readings, limit),
    },
    requests: lists(a.requests, b.requests, limit, (name, r) => ({
      data: fromPage('request', { name }),
      count: r.count,
      sent: r.sent,
      event: r.event,
    })),
    stores: lists(a.stores, b.stores, limit, (name, r) => ({
      data: fromPage('value', { name }),
      count: r.count,
      event: r.event,
    })),
    scripts: {
      ...lists(a.scripts, b.scripts, limit, (name, { codes }) => {
        const [{ size, script }] = codes.values();
        return { data: fromPage('script', { name }), size, script, ...(codes.size > 1 && { codes: codes.size }) };
      }),
      changed: {
        total: changed.length,
        items: changed.slice(0, limit).map((row) => ({
          data: fromPage('script', { name: row.name }),
          a: row.a?.script,
          b: row.b?.script,
          sizes: [row.a?.size ?? null, row.b?.size ?? null], // null: the other one has no such code there
        })),
      },
      same_code_elsewhere: {
        total: moved.length,
        items: moved.slice(0, limit).map(({ name, elsewhere, script }) => ({
          data: fromPage('script', { values: [name, elsewhere] }),
          script,
        })),
      },
    },
    note: NOTE,
  };
}
