// What a recording cannot tell. The recorder looks closely at the first calls of an API and only counts the rest, keeps
// the beginning of long values, and can lose records. So "it is not in the recording" proves nothing as long as one of
// these could hide it.
import { allCallsIn } from './counts.js';
import { cutOf } from './cut-values.js';
import { reading } from './names.js';

const BY = {
  lost: 'records did not fit into the ring',
  ended: 'the process ended before it wrote the last second of its numbers',
  old: 'the recording is older than exact numbers of calls',
};
const byMost = (a, b) => b.calls - a.calls || (a.api < b.api ? -1 : 1);

// Every API with all its calls and those of which the recording has a line and a value.
function callsOfApis({ items, totals }, isWanted) {
  const all = new Map();
  for (const { name, n, ...t } of totals) if (isWanted(t)) all.set(name, (all.get(name) ?? 0) + n);
  const takes = items.filter((i) => i?.kind === 'take' && isWanted(i));
  const told = Map.groupBy(takes, reading);
  for (const name of told.keys()) if (!all.has(name)) all.set(name, 0);
  return [...all].map(([api, calls]) => {
    const seen = allCallsIn(told.get(api) ?? []);
    return { api, calls: Math.max(calls, seen), told: seen };
  });
}

function cutValues({ items, raws }, isWanted) {
  const apis = new Map();
  for (const item of items) {
    if (!item || item.kind !== 'take' || !isWanted(item)) continue;
    const raw = raws.get(item.id);
    const cuts = [raw?.kind, ...(raw?.kinds ?? [])].map(cutOf).filter(Boolean);
    if (!cuts.length) continue;
    const api = reading(item);
    if (!apis.has(api)) apis.set(api, { api, values: 0, longest: 0 });
    const row = apis.get(api);
    row.values += cuts.length;
    row.longest = Math.max(row.longest, ...cuts.map(({ size }) => size));
  }
  return [...apis.values()].sort((a, b) => b.values - a.values);
}

// WASM calls are thinned out after the first thousand of a function. `total` is how often it was called by then.
function wasmCalls(items, isWanted) {
  const calls = items.filter((i) => i?.kind === 'wasm' && isWanted(i));
  const functions = Map.groupBy(calls, (i) => `${i.pid} ${i.worker} ${i.module} ${i.how} ${i.function}`);
  const rows = [...functions.values()].map((list) => ({
    module: list[0].module,
    function: list[0].function,
    calls: list.reduce((most, i) => Math.max(most, i.total ?? 0), 0),
    told: list.filter((i) => i.args).reduce((n, i) => n + (i.count ?? 1), 0),
  }));
  return rows.filter((r) => r.calls > r.told).sort(byMost);
}

const sum = (rows, name) => rows.reduce((n, r) => n + r[name], 0);
const some = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/**
 * What this recording cannot tell, of the whole or of one page: [{ what, n, note, apis?, functions? }].
 * `what`: lost, counted (APIs of which only the number of calls is known), limited (APIs of which later calls are only
 * counted), cut (values of which only the beginning is there), wasm (calls of WebAssembly without values),
 * removed (what had to make room in memory). `n` is how many, `note` a sentence without anything a page chose. `apis`
 * and `functions`
 * are the names behind it, those with the most first.
 */
export function blindSpots(session, { page } = {}) {
  const isWanted = (x) => !x.world && !x.own && (page === undefined || x.page === page);
  const apis = callsOfApis(session, isWanted).sort(byMost);
  const counted = apis.filter((a) => a.calls && !a.told);
  const limited = apis.filter((a) => a.told && a.calls > a.told);
  const cut = cutValues(session, isWanted);
  const wasm = wasmCalls(session.items, isWanted);
  const modules = session.scripts.filter((s) => s.kind === 'wasm' && !s.veiled && isWanted(s));
  const isSilent = modules.length > 0 && !session.items.some((i) => i?.kind === 'wasm' && isWanted(i));
  const { values = 0, bodies = 0 } = session.dropped ?? {};
  const lost = [...Map.groupBy(session.least ?? [], ([, why]) => why)].map(([why, list]) => ({
    what: 'lost',
    n: list.length,
    note: `The numbers of calls in ${some(list.length, 'process', 'processes')} are least numbers: ${BY[why] ?? why}`,
  }));
  return [
    ...lost,
    {
      what: 'counted',
      n: sum(counted, 'calls'),
      note: `Calls of ${some(counted.length, 'API')} that were only counted: no line, no value`,
      apis: counted.map(({ api, calls }) => ({ api, calls })),
    },
    {
      what: 'limited',
      n: sum(limited, 'calls') - sum(limited, 'told'),
      note: `More calls of ${some(limited.length, 'API')} of which only some have a line and a value`,
      apis: limited,
    },
    {
      what: 'cut',
      n: sum(cut, 'values'),
      note: 'Long values of which only the beginning was recorded',
      apis: cut,
    },
    {
      what: 'wasm',
      n: sum(wasm, 'calls') - sum(wasm, 'told'),
      note: `Calls of ${some(wasm.length, 'function')} between JavaScript and WebAssembly without their values`,
      functions: wasm,
    },
    {
      what: 'wasm',
      n: isSilent ? modules.length : 0,
      note: 'WebAssembly modules of which no call was recorded',
    },
    {
      what: 'removed',
      n: values + bodies,
      note: 'Values and bodies that had to make room in memory. Saved recordings still have them',
    },
  ].filter(({ n }) => n > 0);
}

// Which blind spots an answer about one kind of event can come from. Without a kind it can be any.
const READINGS = ['lost', 'counted', 'limited', 'cut', 'removed'];
const HIDES = {
  take: READINGS,
  readings: READINGS,
  wasm: ['lost', 'wasm'],
  send: ['lost', 'removed'],
  requests: ['lost', 'removed'],
  messages: ['lost', 'removed'],
};
const NAMED = 5;

/**
 * What could hide the answer when nothing was found: the blind spots that fit the kind of event, each with a few names.
 * An API whose name holds the text comes first: the page did call it.
 */
export function couldHide(session, { page, kind, text } = {}) {
  const low = text?.toLowerCase();
  const isNamed = ({ api }) => !!low && api.toLowerCase().includes(low);
  const fits = kind ? (HIDES[kind] ?? ['lost']) : undefined;
  return blindSpots(session, { page })
    .filter(({ what }) => !fits || fits.includes(what))
    .map(({ apis, functions: _, ...spot }) => {
      if (!apis) return spot;
      const first = [...apis.filter(isNamed), ...apis.filter((a) => !isNamed(a))];
      const left = first.length - NAMED;
      return { ...spot, apis: first.slice(0, NAMED), ...(left > 0 && { left_out: left }) };
    });
}

/** The calls of APIs with this in their name of which not all were told: [{ api, calls, told }]. */
export function countedOnly(session, { page, isNamed }) {
  const isWanted = (x) => !x.world && !x.own && (page === undefined || x.page === page);
  return callsOfApis(session, isWanted)
    .filter(({ api, calls, told }) => calls > told && isNamed(api))
    .sort(byMost);
}
