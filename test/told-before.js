// What an interpreter set up before the first instruction ran, src/before-run.js, as
// core/src/bin/c1-compare/lifts.rs reads it.
import { Ref } from '../src/shadow.js';

const FLAGS = ['isOwn', 'isOfCode', 'isSaid', 'isChosen', 'isFixed'];

/**
 * `{ places, objects }`: what is so of each place that an instruction read or that lies in a scope, and of each object
 * that was read. `isAsked`: as if somebody had asked for every place, since only then the walk learns what lay in the
 * literals of the script.
 */
export function beforeOf({ before, picked, steps, runs }, isAsked = false) {
  const cells = steps.flatMap((step) => step.stretches.flatMap((s) => [...s.reads]));
  while (isAsked && cells.some(([place, v]) => before.finds(place, v)));
  const refs = new Map(cells.flatMap(([, v]) => (v instanceof Ref ? [[v.id, v]] : [])));
  for (const run of runs) for (const v of run.things.values()) if (v instanceof Ref) refs.set(v.id, v);
  const inScopes = runs.flatMap((run) =>
    [...run.scopes].map(([name, scope]) => `${scope}.${name.slice(name.lastIndexOf('.') + 1)}`),
  );
  for (const [id, v] of refs) if (v.what === 'text') refs.delete(id); // No object
  const names = [...new Set([...cells.map(([place]) => place), ...inScopes])].filter(Boolean);
  const more = isAsked ? ['isWritten'] : [];
  return {
    places: names
      .map((place) => [place, [...FLAGS.filter((flag) => before[flag](place)), ...more]])
      .filter(([, flags]) => flags.length),
    objects: [...refs].map(([id, v]) => {
      const is = {
        ...{ made: before.isMade(v), map: before.isEmptyMap(id) },
        ...{ picked: before.isPicked(v, picked), setUp: before.isSetUpWith(v) },
      };
      return [id, Object.keys(is).filter((name) => is[name]), [false, true, 'early'].indexOf(before.isPassed(v))];
    }),
  };
}
