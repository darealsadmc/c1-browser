// Everything a recording holds, searched at once, as rows for a table: code by its place, events by their line of code.
import { GROUPS, occurrences } from './occurrences.js';
import { Places } from './places.js';
import { Wanted } from './wanted.js';
import { inOrder, momentsOf, wayOf } from './ways.js';

const PLACES = 200; // Of one script
const ROWS = 20_000;
const PIECE = 12; // Milliseconds of work until others have their turn

// What somebody typed: /a pattern/, hex:0a 0b or plain text.
export function wantedOf(text, exact) {
  const [, pattern] = /^\/(.+)\/$/s.exec(text) ?? [];
  const [, bytes] = /^hex:(.+)$/s.exec(text) ?? [];
  if (pattern) return new Wanted(pattern, exact, 'pattern');
  return bytes ? new Wanted(bytes, exact, 'bytes') : new Wanted(text, exact);
}

function codeRows({ script, at, count, more, copies, places }) {
  const map = typeof script.source === 'string' && new Places(script.source, script);
  return places.map(({ offset, length, near }) => {
    const place = map ? map.placeOf(offset) : {};
    const who = { script: script.id, url: script.url, ...place };
    return { group: 'code', at, who, offset, length, near, count, more, copies };
  });
}

// The same line of code doing the same thing is one row with a number of times.
const sameThing = ({ item, hits }) => {
  const { url, script, line, column } = item.who ?? {};
  const name = item.kind === 'send' ? item.id : item.name;
  return JSON.stringify([
    name,
    item.how,
    item.page,
    url,
    script,
    line,
    column,
    hits.map((h) => [h.where, h.field, h.how]),
  ]);
};
function itemRow(group, same) {
  const [{ item, at, hits }] = same;
  const [{ where, field, how, near }] = hits;
  const way = hits.some((h) => h.where !== 'name') ? (wayOf(item, hits) ?? 'used') : undefined;
  return {
    group,
    at,
    id: item.id,
    last: same.at(-1).item.id,
    times: same.length,
    where,
    field,
    how,
    near,
    places: hits.length,
    way,
  };
}

// Gives { rows, total: rows of each kind, first: the row that had the text first, if any had it as a value }.
export async function search(session, { text, exact, ...options }, pause) {
  const wanted = await wantedOf(text, exact).prepare();
  const all = await occurrences(session, wanted, { ...options, places: PLACES, pause });
  const rows = all.filter((o) => o.script).flatMap(codeRows);
  for (const group of GROUPS.slice(1)) {
    const mine = all.filter((o) => o.group === group);
    const named = mine.filter((o) => o.hits.every((h) => h.where === 'name'));
    const moments = [...momentsOf(mine), ...named].sort(inOrder);
    rows.push(...[...Map.groupBy(moments, sameThing).values()].map((same) => itemRow(group, same)));
  }
  rows.sort((a, b) => a.at - b.at || (a.id ?? 0) - (b.id ?? 0));
  const total = Object.fromEntries(GROUPS.map((g) => [g, rows.filter((r) => r.group === g).length]));
  const first = rows.findIndex((r) => r.way);
  if (first >= 0) rows[first].isFirst = true;
  return { rows: rows.slice(0, ROWS), total };
}

// Lets others have their turn while something long goes on, tells how far it is, and ends it once nobody wants it.
export function turns(tell, isWanted) {
  let since = performance.now();
  return (done) => {
    if (performance.now() - since < PIECE) return undefined;
    return new Promise((go, stop) => {
      setTimeout(() => {
        since = performance.now();
        if (!isWanted()) {
          stop(new Error('Something else was asked'));
          return;
        }
        tell(done);
        go();
      });
    });
  };
}
