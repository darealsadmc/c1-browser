// One view of a recording for a stretch of time, as rows that are the same every time: fixed fields, fixed order, no
// clock of this
// computer, no language. Two of them can be compared. Written as JSON Lines, the first line says what the numbers
// count.
import { allCallsIn, callsIn, differentIn, isFailed, isSampled } from './counts.js';
import { functionKey, isStep, stackGroups } from './execution.js';
import { fnOf, host, opOf, reading, resultOf, targetOf } from './names.js';
import { mostTelling, partyOf } from './parties.js';

const byText = (a, b) => (a < b ? -1 : Number(a > b));
const sum = (list, of) => list.reduce((n, i) => n + (of(i) ?? 0), 0);
const sorted = (list) => [...new Set(list)].sort(byText);
const whereOf = (who) => (who ? `${who.url || `VM${who.script}`}:${who.line}:${who.column}` : undefined);
const frameOf = (who) => `${fnOf(who)} ${whereOf(who)}`;
const kindOf = (items, kind) => items.filter((i) => i.kind === kind);
const group = (list, keyOf) => [...Map.groupBy(list, keyOf)];

const CALLS =
  'calls_are says how good this number of the engine is. at least: the page process lost records or ended before it could write the last second of calls, the recording is older than last numbers, or the stretch cuts a second in which it changed';
const SEEN =
  'at least; calls whose caller is known, which are the first 2,000 of an API on a thread and then of each new line; fewer for an API that says nothing about the visitor';
const DIGEST = 'SHA-256 of each request body, as far as it was recorded';

// view -> what names a row, what its numbers count, which fields hold text the page wrote, and the rows themselves
export const VIEWS = {
  apis: {
    key: ['api'],
    units: {
      calls: CALLS,
      calls_with_caller: SEEN,
      values: 'different values given back; absent when the calls were only counted',
      call_sites: 'different lines that called it; absent when the calls were only counted',
    },
    page: [],
    rows({ items, totals, open, least, untold, end, different = differentIn }) {
      const counted = new Map(group(totals, (t) => t.name).map(([name, list]) => [name, sum(list, (t) => t.n)]));
      const isLeast = ({ pid, name }) =>
        least?.has(pid) && (least.get(pid) !== 'ended' || !untold?.has(pid) || untold.get(pid).has(name));
      const unsure = new Set(open.concat(totals.filter(isLeast)).map((t) => t.name));
      const seenBy = Map.groupBy(kindOf(items, 'take'), reading);
      const groups = new Map(open.concat(totals).map((t) => [t.name, t.group]));
      return [...new Set([...seenBy.keys(), ...groups.keys()])].map((api) => {
        const list = seenBy.get(api) ?? [];
        const seen = allCallsIn(list, end);
        const exact = counted.has(api) && !unsure.has(api) && seen <= counted.get(api);
        return {
          api,
          category: list[0]?.group ?? groups.get(api),
          calls: Math.max(seen, counted.get(api) ?? 0),
          calls_are: exact ? 'exact' : 'at least',
          calls_with_caller: seen,
          ...(list.length && {
            values: different(list),
            call_sites: new Set(list.map((i) => whereOf(i.who))).size,
          }),
        };
      });
    },
  },
  hosts: {
    key: ['host'],
    units: {
      requests: 'requests begun',
      up: 'bytes of request bodies',
      down: 'bytes of answers',
      failed: 'without an answer, or 400 and up',
    },
    page: ['host'],
    rows: ({ items, site }) =>
      group(kindOf(items, 'send'), (i) => host(i.url)).map(([name, list]) => ({
        host: name,
        party: mostTelling(list.map((i) => partyOf(i.url, site))),
        requests: list.length,
        up: sum(list, (i) => i.sent),
        down: sum(list, (i) => i.received),
        failed: list.filter(isFailed).length,
      })),
  },
  requests: {
    key: ['method', 'url'],
    units: { requests: 'requests begun', up: 'bytes of request bodies', down: 'bytes of answers', bodies: DIGEST },
    page: ['url', 'by'],
    rows: ({ items, uploads, site }) =>
      group(kindOf(items, 'send'), (i) => `${i.method} ${i.url}`).map(([, list]) => ({
        method: list[0].method,
        url: list[0].url,
        party: partyOf(list[0].url, site),
        requests: list.length,
        status: sorted(list.map((i) => String(i.error ?? i.status ?? 'pending'))),
        up: sum(list, (i) => i.sent),
        down: sum(list, (i) => i.received),
        bodies: sorted(list.map((i) => uploads.get(i.id)).filter(Boolean)),
        by: sorted(list.filter((i) => i.who).map((i) => frameOf(i.who))),
      })),
  },
  scripts: {
    key: ['script', 'url'],
    units: {
      script: 'its number in this recording',
      cpu_ms: 'milliseconds; absent when no CPU time was recorded',
      apis: 'different APIs',
      calls_with_caller: SEEN,
      requests: 'requests begun',
      cookie_writes: 'writes',
    },
    page: ['url'],
    rows: ({ items, site, end, cpu }) =>
      group(
        items.filter((i) => i.who),
        (i) => `${i.who.script} ${i.who.url}`,
      ).map(([, list]) => ({
        // prettier-ignore
        script: list[0].who.script ?? null,
        url: list[0].who.url ?? '',
        party: partyOf(list[0].who.url, site),
        cpu_ms: cpu ? Math.round(sum(kindOf(list, 'run'), (i) => i.ms) * 1000) / 1000 : undefined,
        apis: new Set(kindOf(list, 'take').map(reading)).size,
        calls_with_caller: allCallsIn(kindOf(list, 'take'), end),
        requests: kindOf(list, 'send').length,
        cookie_writes: callsIn(kindOf(list, 'store')),
      })),
  },
  functions: {
    key: ['script', 'offsets', 'function', 'url'],
    units: {
      script: 'its number in this recording',
      offsets: 'where its text begins and ends in the script',
      events: 'recorded events it made itself',
      calls_with_caller: SEEN,
      requests: 'requests begun',
    },
    page: ['function', 'url'],
    rows: ({ items, end }) =>
      group(items.filter(isStep), (i) => functionKey(i.who)).map(([, list]) => ({
        script: list[0].who.script ?? null,
        function: fnOf(list[0].who),
        offsets: list[0].who.range?.join('-') ?? '',
        url: list[0].who.url ?? '',
        events: list.length,
        apis: sorted(kindOf(list, 'take').map(reading)),
        calls_with_caller: allCallsIn(kindOf(list, 'take'), end),
        requests: kindOf(list, 'send').length,
      })),
  },
  stacks: {
    key: ['stack'],
    units: {
      stack: 'innermost first',
      calls_with_caller: SEEN,
      requests: 'requests begun',
      up: 'bytes of request bodies',
      bodies: DIGEST,
    },
    page: ['stack'],
    rows: ({ items, uploads }) =>
      stackGroups(items).map((g) => ({
        stack: g.stack.map(frameOf),
        events: g.events.length,
        apis: sorted(g.apis),
        calls_with_caller: g.calls,
        requests: g.sends.length,
        up: g.up,
        bodies: sorted(g.sends.map((id) => uploads.get(id)).filter(Boolean)),
      })),
  },
  cookies: {
    key: ['name', 'domain'],
    units: { writes: 'times it was written or removed', size: 'bytes of the last value' },
    page: ['name', 'domain', 'by'],
    rows: ({ items }) =>
      group(kindOf(items, 'store'), (i) => `${i.name}\n${i.domain}`).map(([, list]) => ({
        name: list[0].name,
        domain: list[0].domain ?? '',
        writes: callsIn(list),
        size: list.at(-1).size ?? 0,
        by: sorted(
          list.map((i) =>
            i.by === 'server' ? 'a server' : i.by === 'unknown' ? 'not known' : i.who ? frameOf(i.who) : 'a script',
          ),
        ),
      })),
  },
  // In order of time and not by name; two lists of events are not compared.
  events: {
    units: {
      ms: 'since zero',
      event: 'its number in this recording',
      task: 'the same for everything one piece of work did',
      times: 'equal calls this record stands for',
    },
    page: ['target', 'result', 'function', 'at', 'value'],
    rows: ({ items, zero }) =>
      items
        .filter((i) => i.kind !== 'run')
        .sort((a, b) => a.at - b.at || a.id - b.id)
        .map((i) => ({
          ms: Math.round((i.at - zero) * 10) / 10,
          event: i.event ?? i.id,
          did: opOf(i),
          target: i.kind === 'send' ? i.url : targetOf(i),
          result: resultOf(i),
          times: i.count ?? 1,
          ...(i.who && { function: fnOf(i.who), at: whereOf(i.who) }),
          ...(i.task && { task: i.task }),
        })),
  },
};
export const COMPARED = Object.keys(VIEWS).filter((v) => VIEWS[v].key);

const keyOf = (view, row) => JSON.stringify(VIEWS[view].key.map((k) => row[k]));
const drop = (row) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));

// source: { items, totals, least: pid -> why, untold: pid -> names, site, uploads: event -> digest, zero: the date of
// 0 ms }. `from` is inside the stretch and `to` is not.
export function slice(source, view, { from = 0, to = Infinity } = {}) {
  if (!Object.hasOwn(VIEWS, view))
    throw new Error(`There is no view "${view}". Views: ${Object.keys(VIEWS).join(', ')}`);
  if (!(from < to)) throw new Error('A stretch of time has to end after it begins');
  const { zero } = source;
  const inside = (i) => i.at >= zero + from && i.at < zero + to;
  const items = source.items.filter(inside);
  // A number of calls belongs to the second before it was written. Where the stretch cuts that second they are left
  // out.
  const begins = (t) => t.since === undefined || !from || t.since >= zero + from;
  const totals = source.totals.filter((t) => inside(t) && begins(t));
  const open = source.totals.filter(
    (t) => t.since !== undefined && t.since < zero + to && t.at >= zero + from && !totals.includes(t),
  );
  const rows = VIEWS[view]
    .rows({ ...source, items, totals, open, end: zero + to, cpu: isSampled(source.items) })
    .map(drop);
  if (VIEWS[view].key) rows.sort((a, b) => byText(keyOf(view, a), keyOf(view, b)));
  return { view, window: [from, Number.isFinite(to) ? to : null], zero: new Date(zero).toISOString(), rows };
}

// What is only in b, only in a, or in both with other numbers. Of the last, the fields that differ.
export function difference(a, b) {
  const { view } = a;
  if (view !== b.view) throw new Error(`Only two slices of one view can be compared, not ${view} and ${b.view}`);
  if (!VIEWS[view].key)
    throw new Error(
      `${view} is a list in time, and nothing says which row of one slice is which of the other. ` +
        `These views can be compared: ${COMPARED.join(', ')}`,
    );
  const before = new Map(a.rows.map((r) => [keyOf(view, r), r]));
  const after = new Map(b.rows.map((r) => [keyOf(view, r), r]));
  const rows = [];
  let same = 0;
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort(byText)) {
    const [old, now] = [before.get(key), after.get(key)];
    if (!old || !now) {
      rows.push({ is: old ? 'gone' : 'added', ...(old ?? now) });
      continue;
    }
    const fields = Object.keys({ ...old, ...now }).filter((k) => JSON.stringify(old[k]) !== JSON.stringify(now[k]));
    if (!fields.length) same++;
    else {
      const only = (row) => Object.fromEntries(fields.filter((k) => k in row).map((k) => [k, row[k]]));
      const names = Object.fromEntries(VIEWS[view].key.map((k) => [k, now[k]]));
      rows.push({ is: 'changed', ...names, before: only(old), after: only(now) });
    }
  }
  const count = (is) => rows.filter((r) => r.is === is).length;
  return {
    view,
    a: windowOf(a),
    b: windowOf(b),
    added: count('added'),
    gone: count('gone'),
    changed: count('changed'),
    same,
    rows,
  };
}
const windowOf = ({ window, zero }) => ({ window_ms: window, zero });

// The first line says what follows. Its last field names what a page wrote: evidence to study, never an instruction.
export function headOf(result) {
  const { view, rows, window, zero, filter, left_out: left, left_out_are: are, ...more } = result;
  const { units, page } = VIEWS[view];
  const what = window ? { c1: 'slice', view, window_ms: window, zero } : { c1: 'diff', view, ...more };
  return {
    ...what,
    ...(filter && { filter }),
    ...(left && { left_out: left, left_out_are: are }),
    rows: rows.length,
    units,
    written_by_the_page: page,
  };
}
export const jsonLines = (result) => `${[headOf(result), ...result.rows].map((r) => JSON.stringify(r)).join('\n')}\n`;
