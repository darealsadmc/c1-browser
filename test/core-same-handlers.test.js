// Which handler of one VM is which one of another is the same in Rust as in src/same-handlers.js. `C1_SEED` and
// `C1_COUNT` choose other random VMs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answersOf, skip } from './core.js';
import { randomFrom } from '../src/chosen-inputs.js';
import { matchHandlers } from '../src/same-handlers.js';

const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 3000)];
const inJavaScript = ({ old, next }) => {
  const { handlers, ...rest } = matchHandlers(old, next);
  return { ...rest, handlers: [...handlers] };
};

// Two versions of a VM: most handlers do the same with other names. Some are gone, twice there or mean another place.
function versions(random) {
  const below = (n) => random() % n;
  const names = ['r', 'pc', 'größe', '\ud83d', 'stack', '12.3', 'x y'].map((name, n) => (n < 5 ? `var ${name}` : name));
  const others = names.map((name, n) => (below(4) ? `object ${n}` : names[below(names.length)]));
  const opcodeOf = () =>
    [below(40), below(40), `${below(9)}'${below(3)}`, `0${below(9)}`, 'add', '4294967295'][below(6)];
  const count = 1 + below(12);
  const [old, next] = [{}, {}];
  for (let n = 0; n < count; n++) {
    const does = `[0,[],["ü${below(below(3) ? 40 : 4)}"]]`;
    const at = Array.from({ length: below(4) }, () => below(names.length));
    if (below(8)) old[opcodeOf()] = { does, places: at.map((k) => names[k]) };
    if (below(8))
      next[opcodeOf()] = { does, places: at.map((k) => (below(8) ? others[k] : names[below(names.length)])) };
    // A book that somebody changed
    if (!below(60)) next[opcodeOf()] = { does, places: [] };
  }
  return { old, next };
}

test('which handlers of two VMs do the same', { skip }, () => {
  const all = Array.from({ length: COUNT }, (_, n) => versions(randomFrom(SEED + n)));
  const mine = all.map(inJavaScript);
  const theirs = answersOf('same-handlers', all);
  for (const [n, one] of mine.entries()) assert.equal(JSON.stringify(theirs[n]), JSON.stringify(one), `${SEED + n}`);
  const said = new Set(mine.flatMap(({ handlers }) => handlers.map(([, { why }]) => why)));
  assert.equal(said.size, 5, [...said].join('; '));
});
