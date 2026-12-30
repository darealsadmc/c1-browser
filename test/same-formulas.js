// Compares what two lifts of one recording say about every way of every handler.
import assert from 'node:assert/strict';
import { explain, isExplained } from '../src/explain.js';
import { Ref } from '../src/shadow.js';

const spell = (f) => JSON.stringify(f, (_, v) => (typeof v === 'symbol' ? String(v) : v instanceof Ref ? v.what : v));
// Way of a handler -> its formulas as a text, null if nothing explains it.
function formulasOf(lifted) {
  const found = new Map();
  for (const o of explain(lifted).opcodes.values()) {
    for (const [at, ways] of o.blocks) {
      for (const w of ways) {
        const effects = w.effects.map((e) => [e.target ?? e.place, e.f]);
        const all = [w.conditions, w.next, w.ends, w.calls.map((c) => c.f), effects, w.assumes, w.split];
        found.set(`${o.opcode} ${at} ${w.path}`, isExplained(w) ? spell(all) : null);
      }
    }
  }
  return found;
}
// Scopes and objects get their names in the order in which they are met. `names` holds which stands for which.
function isSame(a, b, names) {
  const NAME = /"(?:s\d+(?=\.)|o\d+(?="))/g;
  if (a === null || b === null) return a === b;
  if (a.replace(NAME, '') !== b.replace(NAME, '')) return false;
  const others = b.match(NAME) ?? [];
  return (a.match(NAME) ?? []).every((name, n) => {
    if (!names.has(name) && ![...names.values()].includes(others[n])) names.set(name, others[n]);
    return names.get(name) === others[n];
  });
}

/** Throws if one of them has a way that the other does not have, or another formula for it. */
export function assertSame(whole, lifted) {
  const [all, few] = [whole, lifted].map(formulasOf);
  assert.deepEqual([...few.keys()].sort(), [...all.keys()].sort());
  const names = new Map();
  for (const [way, f] of few) assert.ok(isSame(all.get(way), f, names), `${way}\n${all.get(way)}\n${f}`);
}
