// What a recording knows about places in one script: which calls were made there, which functions were called from
// there, and who called the functions of the script. All of it from recorded stacks, see execution.js.
import { callsOf } from './counts.js';
import { functionKey, isStep } from './execution.js';
import { opOf, targetOf } from './names.js';

function entryOf(map, key, make) {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
}
const byPlace = (a, b) => a.at - b.at;
const most = (map) => [...map.values()].sort((a, b) => b.n - a.n);

// `scripts` is number -> Places: the script, and others with the very same text. Gives back
//   sites      { at, events: [{ kind, op, target, calls, n, id }] }   calls of the browser; `id` is the last event,
//              `calls` at least so many, `n` recorded events
//   calls      { at, to: [{ key, who, n }] }                          functions called there; `n` events behind them
//   functions  { at, key, who, n, ms, runs, from: [{ who, n }] }      functions that led to an event, and their callers
export function marksOf(items, scripts) {
  const [sites, calls, functions] = [new Map(), new Map(), new Map()];
  const offsetOf = (who) => scripts.get(who.script)?.offsetOf(who);
  // Functions of equal texts are one function.
  const nameOf = (who) => functionKey(scripts.has(who.script) ? { ...who, script: 0 } : who);
  const functionAt = (who) => {
    const made = () => ({ at: who.range?.[0], key: functionKey(who), who, n: 0, ms: 0, runs: 0, from: new Map() });
    return entryOf(functions, nameOf(who), made);
  };

  function step(item) {
    const met = new Set(); // A function that calls itself is one function
    item.stack.forEach((who, k) => {
      if (!scripts.has(who.script)) return;
      const at = offsetOf(who);
      const mine = functionAt(who);
      if (!met.has(mine)) mine.n++;
      met.add(mine);
      const caller = item.stack[k + 1];
      if (caller) entryOf(mine.from, `${nameOf(caller)}|${caller.line}:${caller.column}`, () => ({ who: caller, n: 0 })).n++; // prettier-ignore
      if (at === undefined) return;
      if (k) {
        const callee = item.stack[k - 1];
        const site = entryOf(calls, at, () => ({ at, to: new Map() }));
        entryOf(site.to, nameOf(callee), () => ({ key: functionKey(callee), who: callee, n: 0 })).n++;
        return;
      }
      const site = entryOf(sites, at, () => ({ at, events: new Map() }));
      const [op, target] = [opOf(item), targetOf(item)];
      const event = entryOf(site.events, `${op} ${target}`, () => ({ kind: item.kind, op, target, calls: 0, n: 0 }));
      event.calls += callsOf(item);
      event.n++;
      event.id = item.id;
    });
  }
  for (const item of items) {
    if (isStep(item)) step(item);
    else if (item.kind === 'run' && scripts.has(item.who?.script)) {
      const mine = functionAt(item.who);
      mine.ms += item.ms;
      mine.runs += item.count ?? 1;
    }
  }
  return {
    sites: [...sites.values()].map((s) => ({ ...s, events: most(s.events) })).sort(byPlace),
    calls: [...calls.values()].map((s) => ({ ...s, to: most(s.to) })).sort(byPlace),
    // Old recordings do not say where a function begins.
    functions: [...functions.values()]
      .filter((f) => f.at !== undefined)
      .map((f) => ({ ...f, from: most(f.from) }))
      .sort(byPlace),
  };
}

// A page can compile the same text again and again. What one copy did is shown in all of them.
export const sameText = (scripts, script) =>
  scripts.filter((s) => s === script || (s.page === script.page && s.source === script.source));
