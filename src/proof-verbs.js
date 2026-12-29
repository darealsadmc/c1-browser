// The verbs that compare two formulas and that look for a shorter one. src/equal.js and src/simplify-bits.js do it.
import { KINDS } from './chosen-inputs.js';
import { equal } from './equal.js';
import { formulaOf } from './expression.js';
import { text } from './formula.js';
import { simplify } from './simplify-bits.js';
import { fromPage } from './untrusted.js';

const LONG = 2000;
const cut = (s) => (s.length > LONG ? `${s.slice(0, LONG)}... (${s.length} characters)` : s);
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

const SIGN = 'For some inputs one gives 0 and the other -0, which counts as the same here';

function proofSaid({ verdict, kinds, cases, by, why, counter, hasSign }) {
  return {
    verdict,
    ...(by && { rests_on: by }),
    ...(why && { why }),
    cases,
    holds_for: holdsFor(kinds),
    ...(hasSign && { note: SIGN }),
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
    simplify: {
      about:
        'A shorter formula for mixed bit arithmetic, such as x + y for (x ^ y) + 2 * (x & y). Only what is proven is put into the formula, so it needs solver: true, or unknown values with few possibilities. What is shorter and was only tested is listed apart, and may be wrong.',
      args: ['formula'],
      need: ['formula'],
      props: { formula: str('A JavaScript expression'), ...shared },
      async run({ formula, ...rest }) {
        const found = await simplify(formulaOf(formula), options(rest));
        const pair = ({ from, to }) => fromPage('script', { from: cut(text(from)), to: cut(text(to)) });
        return {
          data: fromPage('script', { formula: cut(text(found.formula)) }),
          size: { before: found.before, after: found.after, counts: 'operators, numbers and names' },
          holds_for: holdsFor(found.kinds),
          ...(found.hasSign && { note: SIGN }),
          proven: found.proven.map((p) => ({ rests_on: p.by, ...(p.hasSign && { note: SIGN }), data: pair(p) })),
          ...(found.open.length && {
            only_tested: found.open.map((o) => ({ verdict: o.verdict, cases: o.cases, why: o.why, data: pair(o) })),
          }),
        };
      },
    },
  };
}
