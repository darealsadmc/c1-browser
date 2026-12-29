// The verb that compares two formulas. src/equal.js does it.
import { KINDS } from './chosen-inputs.js';
import { equal } from './equal.js';
import { formulaOf } from './expression.js';
import { fromPage } from './untrusted.js';

const plain = (v) => (typeof v === 'bigint' ? `${v}n` : typeof v === 'number' && !Number.isFinite(v) ? String(v) : v);

/** 'x=u32, r[3]=u8' as an object. */
export function kindsFrom(words = '') {
  const found = [...words.matchAll(/\s*(.+?)\s*=\s*([a-z]\w*)\s*(?:,|$)/gy)];
  if (found.map((m) => m[0]).join('') !== words) throw new Error('kinds looks like x=u32, r[3]=u8');
  return Object.fromEntries(found.map(([, name, kind]) => [name, kind]));
}
const holdsFor = (kinds) =>
  Object.entries(kinds).map(([name, kind]) => ({ data: fromPage('script', { name }), can_be: KINDS[kind] }));
const result = (r) => ('error' in r ? { gives: `an error, ${r.error}` } : { data: fromPage('value', { value: plain(r.value) }) }); // prettier-ignore

function proofSaid({ verdict, kinds, cases, by, why, counter, hasSign }) {
  return {
    verdict,
    ...(by && { rests_on: by }),
    ...(why && { why }),
    cases,
    holds_for: holdsFor(kinds),
    ...(hasSign && { note: 'For some inputs one gives 0 and the other -0, which counts as the same here' }),
    ...(counter && {
      differs_for: [...counter.inputs].map(([name, value]) => ({
        data: fromPage('value', { name, value: plain(value) }),
      })),
      first: result(counter.a),
      second: result(counter.b),
    }),
  };
}

export function proofVerbs({ str, int, flag }) {
  const shared = {
    kinds: str(`What the unknown values can be, such as x=u32, r[3]=u8. Default i32. ${Object.entries(KINDS).map(([k, v]) => `${k}: ${v}`).join('; ')}`), // prettier-ignore
    solver: flag('Also ask the solver Z3. It is started for this in a process of its own, without network or files'),
    seconds: int('How long the solver may take for one question, default 10', 1, 300),
  };
  const options = ({ kinds, solver, seconds }) => ({ kinds: kindsFrom(kinds), solver, seconds });
  return {
    prove: {
      about:
        'Whether two formulas give the same, as JavaScript calculates them. refuted comes with the simplest input found for which they differ; proven holds for every input of the named kinds; tested means only that no difference was found in so many cases; open means that the solver had no answer in its time. Only whole numbers up to 2 ** 53, bits and BigInt can be proven. Names, and parts such as r[3], stand for unknown values.',
      args: ['first', 'second'],
      need: ['first', 'second'],
      props: { first: str('A JavaScript expression'), second: str('Another one'), ...shared },
      async run({ first, second, ...rest }) {
        return proofSaid(await equal(formulaOf(first), formulaOf(second), options(rest)));
      },
    },
  };
}
