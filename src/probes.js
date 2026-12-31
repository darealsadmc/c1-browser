// The probe map: everything a page asked the browser about itself, its machine and its visitor, the lines that ask, and
// where the answers went as far as they can be recognised in what it sent, stored or handed on.
import { callsOf } from './counts.js';
import { functionKey } from './execution.js';
import { PACKING } from './flows.js';
import { host } from './names.js';
import { differentValues } from './whole-values.js';

// Listening for the page's own events, building the page and packing ask nothing about anybody.
const NO_PROBE = new Set([PACKING, 'Page events', 'Page building']);
const VALUES = 5;
const isProbe = (i) => i.kind === 'take' && i.how !== 'set' && !i.world && !i.own && !NO_PROBE.has(i.group);

// The way out that says most: over the network, to the disk, to another window or worker, into a module, or only into
// a
// function that packs, such as TextEncoder.encode. After that a value can be encrypted and is not recognised any
// more.
const WAYS = ['send', 'store', 'message', 'wasm', 'take'];
export const WAY = { send: 'sent to', store: 'stored in', message: 'posted by', wasm: 'given to', take: 'packed by' };
const placeOf = (item) => (item.kind === 'send' ? host(item.url) : (item.name ?? ''));

// One entry for each host, cookie or module, with its fields.
export function waysOut(session, ends = []) {
  const all = Map.groupBy(ends, ({ to }) => {
    const item = session.items[to - 1];
    return `${WAYS.indexOf(item.kind)} ${placeOf(item)}`;
  });
  const ways = [...all].map(([key, hits]) => {
    const item = session.items[hits[0].to - 1];
    const fields = Map.groupBy(hits, (h) => h.field);
    return {
      kind: item.kind,
      to: placeOf(item),
      ids: [...new Set(hits.map((h) => h.to))],
      fields: [...fields].map(([field, same]) => ({ field, how: same[0].how, sure: same.some((h) => h.sure) })),
      sure: hits.some((h) => h.sure),
      key,
    };
  });
  return ways.sort((a, b) => (a.key < b.key ? -1 : 1)).map(({ key, ...way }) => way);
}

// Gives { probes, functions, isCut }.
// probes: [{ api, group, calls, values, different, lines, functions, first, last, into, isMissed }] in the order they
// were first asked; `isMissed` when some of the answers were not compared with what was sent.
// functions: who asks most, [{ who, apis, groups }]. isCut: something sent held more values than are looked at.
export async function probesOf(session, items, page) {
  const ends = await session.ends(page);
  const asked = items.filter(isProbe);
  const probes = [...Map.groupBy(asked, (i) => i.name)].map(([api, list]) => {
    const values = new Set(list.map((i) => i.value).filter((v) => v !== undefined));
    const lines = Map.groupBy(list, ({ who }) => `${who?.url} ${who?.script} ${who?.line}:${who?.column}`);
    return {
      api,
      group: list[0].group,
      calls: list.reduce((n, i) => n + callsOf(i), 0),
      values: [...values].slice(0, VALUES),
      different: differentValues(session, list),
      lines: [...lines.values()].map((same) => ({ who: same[0].who, n: same.length })).sort((a, b) => b.n - a.n),
      functions: new Set(list.filter((i) => i.who).map((i) => functionKey(i.who))).size,
      first: list[0].id,
      last: list.at(-1).id,
      at: list[0].at,
      into: waysOut(session, ends.get(api)),
      isMissed: ends.missed.has(api),
    };
  });
  return { probes: probes.sort((a, b) => a.at - b.at), functions: askers(asked), isCut: ends.isCut };
}

function askers(asked) {
  const all = Map.groupBy(
    asked.filter((i) => i.who),
    (i) => functionKey(i.who),
  );
  const rows = [...all.values()].map((list) => ({
    who: list[0].who,
    apis: new Set(list.map((i) => i.name)).size,
    groups: [...new Set(list.map((i) => i.group))],
    first: list[0].id,
  }));
  return rows.sort((a, b) => b.apis - a.apis);
}
