// An interpreter hands its state from function to function, so one object has many names: `f4.r0`, `f11.a0`, `f20.a0`.
// Here each of them gets the name of a variable that holds this object during the whole run and is never written, if it
// held nothing else in any step, and if it was only handed on: `current = lists[x]` can find another list next time.
import { change } from './formula.js';
import { Ref } from './shadow.js';

const isRegister = (name) => /^f\d+\./.test(name);

/** Rewrites the formulas of all steps. `steps` are those of src/lift.js. */
export function giveOneName(steps) {
  const held = new Map(); // Variable -> Map run -> the object it held, or null if there were several
  const written = new Map(); // Variable -> the formulas for what was put into it
  const see = (name, run, v) => {
    if (!held.has(name)) held.set(name, new Map());
    const mine = held.get(name);
    if (!mine.has(run)) mine.set(run, v instanceof Ref ? v : null);
    else if (mine.get(run) !== v) mine.set(run, null);
  };
  for (const { run, stretches } of steps) {
    for (const s of stretches) {
      for (const [name, v] of s.reads) if (name && /^[a-z]/.test(name)) see(name, run, v);
      for (const { place, target, f, v } of s.effects) {
        if (target) continue;
        if (!written.has(place)) written.set(place, new Map());
        written.get(place).set(JSON.stringify(f), f);
        see(place, run, v);
      }
    }
  }
  const isOne = ([, mine]) => [...mine.values()].every(Boolean);
  const all = [...held].filter(isOne);
  // One that every run has is the best name for the others.
  const homes = all.filter(([name]) => !written.has(name)).sort(([, a], [, b]) => b.size - a.size);
  const names = new Map();
  for (const [name, mine] of all) {
    if (!isRegister(name)) continue;
    const isSame = ([, home]) => [...mine].every(([run, v]) => home.get(run) === v);
    const home = homes.find(isSame)?.[0];
    if (home && home !== name) names.set(name, home);
  }
  const isHandedOn = (name, home) =>
    [...(written.get(name)?.values() ?? [])].every(([op, from]) => op === 'var' && (from === home || names.get(from) === home)); // prettier-ignore
  for (let before = -1; before !== names.size;) {
    before = names.size;
    for (const [name, home] of names) if (!isHandedOn(name, home)) names.delete(name);
  }
  if (!names.size) return names;
  const done = new Map(); // Formulas are shared by steps
  const rename = (f) => {
    if (!f) return f;
    if (!done.has(f))
      done.set(
        f,
        change(f, (g) => (g[0] === 'var' && names.has(g[1]) ? ['var', names.get(g[1])] : g)),
      );
    return done.get(f);
  };
  for (const { run, stretches } of steps) {
    for (const s of stretches) {
      for (const name of [...s.reads.keys()]) {
        const home = names.get(name);
        if (home) s.reads.set(home, held.get(home).get(run));
      }
      s.conditions = s.conditions.map(([f, answer]) => [rename(f), answer]);
      s.aliases = s.aliases.map(([f, ...rest]) => [rename(f), ...rest]);
      s.effects = s.effects
        .filter((e) => e.target || !names.has(e.place))
        .map((e) => ({ ...e, target: e.target?.map(rename) ?? null, f: rename(e.f) }));
      s.calls = s.calls.map((c) => ({ ...c, f: rename(c.f) }));
      s.next = rename(s.next);
      s.here = rename(s.here);
      if (s.ends?.returns) s.ends = { returns: rename(s.ends.returns) };
      if (s.known.size) s.known = new Map([...s.known].map(([key, v]) => [JSON.stringify(rename(JSON.parse(key))), v]));
    }
  }
  return names;
}

/**
 * What a run left behind for the script is read by code around the VM, which finds the list in its own way. The program
 * wrote to it by the name of a variable, if one held this list during the whole run, so the output gets that name too.
 */
export function nameOutputs(steps, runs) {
  const waiting = runs.filter((r) => r.outputs.size);
  for (const run of waiting) {
    const mine = steps.filter((s) => s.run === run.index).flatMap((s) => s.stretches);
    const changed = new Set(mine.flatMap((s) => s.effects.filter((e) => !e.target).map((e) => e.place)));
    const finder = new Map(); // Place that was written -> the variable that its list was found in, or null for several
    for (const { effects } of mine) {
      for (const { place, target } of effects) {
        if (!run.outputs.has(place) || !target) continue;
        const [op, name] = target[0];
        const isFixed = op === 'var' && !changed.has(name) && (!finder.has(place) || finder.get(place) === name);
        finder.set(place, isFixed ? name : null);
      }
    }
    for (const [place, name] of finder) {
      const [op, , key] = run.outputs.get(place);
      if (name) run.outputs.set(place, [op, ['var', name], key]);
    }
  }
}
