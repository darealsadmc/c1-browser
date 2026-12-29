// Whether two formulas give the same. The answer says what it rests on:
//
//   refuted   there is an input for which they differ, and here it is
//   proven    for every input of the kinds that are named, by the solver or because all inputs were tried
//   tested    no difference in so many inputs. The solver was not asked, or this is nothing it can prove
//   open      no difference in so many inputs, and the solver had no answer in its time; or the only ones that differ
//             may be inputs that cannot exist
//
// 0 and -0 count as the same, and so do NaN and NaN.
import { countOf, inputsFor, isOfKind, KINDS, simplerThan } from './chosen-inputs.js';
import { calculate, inside, unknownsOf } from './expression.js';
import { callsIn, Readings, Unsettled } from './readings.js';
import { asQuestion } from './formula-smt.js';
import { text, walk } from './formula.js';
import { canBe } from './solver.js';

const TRIES = 5000;
const WORK = 10_000_000; // Parts of formulas that are calculated at most, which is a few seconds
const ROUNDS = 200; // Of making an input simpler
const EVERY = 65536; // So few inputs are tried one by one

const failed = Symbol('it ends with an error');
function given(f, values, kinds) {
  try {
    return calculate(f, values, kinds);
  } catch (e) {
    return { [failed]: e.name, isLost: e.name === 'TooLong' };
  }
}
export function isEqual(a, b) {
  if (a?.isLost || b?.isLost) return true; // Not known to differ
  if (a?.[failed] || b?.[failed]) return a?.[failed] === b?.[failed];
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}
const said = (v) => (v?.[failed] ? { error: v[failed] } : { value: v });

/** The unknown values with their kinds, where `chosen` has some: { 'r[3]': 'u32' }. The others are 32-bit numbers. */
export function kindsOf(formulas, chosen = {}) {
  for (const [name, kind] of Object.entries(chosen))
    if (!Object.hasOwn(KINDS, kind))
      throw new Error(`${name} cannot be ${kind}. Kinds: ${Object.keys(KINDS).join(', ')}`);
  const texts = Object.fromEntries(Object.entries(chosen).filter(([, kind]) => kind === 'text'));
  const kinds = {};
  for (const [name, f] of new Readings(formulas, texts).unknowns) {
    const isLetter = f[0] === 'char' || (f[0] === 'call' && f[1] === 'charCodeAt');
    kinds[name] = Object.hasOwn(chosen, name) ? chosen[name] : isLetter ? 'u16' : 'i32';
  }
  const idle = Object.keys(chosen).filter((name) => !Object.hasOwn(kinds, name));
  if (idle.length) throw new Error(`Not in the formulas: ${idle.join(', ')}. They have ${Object.keys(kinds).join(', ') || 'no unknown values'}`); // prettier-ignore
  return kinds;
}

// The same difference with inputs that are easier to look at: one value after the other, while they still differ.
function simplest(a, b, kinds, inputs, settled) {
  const both = (input) => {
    const values = settled(input);
    return values ? [given(a, values, kinds), given(b, values, kinds)] : [];
  };
  let isSimpler = true;
  for (let round = 0; isSimpler && round < ROUNDS; round++) {
    isSimpler = false;
    for (const [name, value] of inputs) {
      const found = simplerThan(value)
        .filter((v) => isOfKind(v, kinds[name]))
        .find((v) => !isEqual(...both(new Map(inputs).set(name, v))));
      if (found === undefined) continue;
      inputs = new Map(inputs).set(name, found);
      isSimpler = true;
    }
  }
  const [x, y] = both(inputs);
  return { inputs: settled(inputs), a: said(x), b: said(y) };
}

// The input as it can exist, null if it cannot, and `why` when nobody can tell.
function settling(readings, kinds) {
  const settled = (input) => {
    try {
      return readings.settle(input, (v, name) => isOfKind(v, kinds[name]));
    } catch (e) {
      settled.why ??= e instanceof Unsettled ? e.message : `a place cannot be calculated: ${e.name}`;
      return null;
    }
  };
  return settled;
}

/** Whether they differ for one of the inputs: { cases, isAll, counter?, hasSign?, lost?: why some were left out } */
export function tryOut(a, b, kinds, { tries = TRIES } = {}) {
  const names = Object.keys(kinds);
  const settled = settling(new Readings([a, b], kinds), kinds);
  const list = Object.values(kinds);
  const parts = [...walk(a), ...walk(b)];
  const most = Math.max(100, Math.min(tries, Math.floor(WORK / parts.length)));
  let isAll = countOf(list) <= EVERY && countOf(list) * parts.length <= WORK;
  const constants = parts.filter((f) => f[0] === 'num').map((f) => f[1]);
  let cases = 0;
  let hasSign = false; // Somewhere one gave 0 and the other -0
  for (const input of inputsFor(list, constants, isAll ? EVERY : most)) {
    const chosen = new Map(names.map((name, n) => [name, input[n]]));
    const values = settled(chosen);
    if (!values) continue; // There is no such input, or nobody knows
    const [x, y] = [given(a, values, kinds), given(b, values, kinds)];
    if (x?.isLost || y?.isLost) {
      isAll = false;
      continue; // Not counted, because nobody knows what it gives
    }
    cases++;
    if (!isEqual(x, y)) return { cases, isAll: false, counter: simplest(a, b, kinds, chosen, settled) };
    hasSign ||= x === 0 && y === 0 && !Object.is(x, y);
  }
  return {
    cases,
    isAll: isAll && !settled.why,
    ...(hasSign && { hasSign }),
    ...(settled.why && { lost: settled.why }),
  };
}

/**
 * { verdict, kinds, cases, by?, counter?, why?, hasSign? }. `solver: true` asks Z3 when no difference was found, for at
 * most `seconds`.
 */
export async function equal(a, b, { kinds: chosen, solver = false, seconds = 10, tries } = {}) {
  const kinds = kindsOf([a, b], chosen);
  const readings = new Readings([a, b], kinds);
  const { isAll, counter, lost, ...found } = tryOut(a, b, kinds, { tries });
  const about = { kinds, ...found };
  if (counter && readings.doubt) return { verdict: 'open', ...about, why: readings.doubt };
  if (counter) return { verdict: 'refuted', ...about, counter };
  if (!found.cases) return { verdict: 'open', ...about, why: `None of the inputs could be calculated${lost ? `: ${lost}` : ''}` }; // prettier-ignore
  const calls = callsIn([a, b], kinds);
  if (calls.length)
    return { verdict: 'tested', ...about, why: `${calls.slice(0, 3).join(', ')} can give something else at each call, and was taken as one value` }; // prettier-ignore
  if (isAll) return { verdict: 'proven', ...about, by: 'every input was tried' };
  if (text(a) === text(b)) return { verdict: 'proven', ...about, by: 'they are the same formula' };
  if (!solver) return { verdict: 'tested', ...about, why: 'The solver was not asked' };

  let asked;
  try {
    asked = asQuestion(a, b, readings.unknowns, kinds, readings.rules());
  } catch (e) {
    if (e.name !== 'Unprovable') throw e;
    return { verdict: 'tested', ...about, why: `The solver cannot prove this: ${e.message}` };
  }
  const names = [...asked.names.values()];
  const { state, values } = await canBe(asked.question, names.map((n) => n.name), { seconds }); // prettier-ignore
  if (state === 'no') return { verdict: 'proven', ...about, by: 'the solver Z3' };
  if (state === 'open') return { verdict: 'open', ...about, why: `The solver had no answer after ${seconds} seconds` };
  // What the solver says is not believed either: the formulas are calculated with its input.
  const input = new Map([...asked.names].map(([key, { name, kind }]) => [key, fromBits(values.get(name), kind)]));
  const settled = settling(readings, kinds);
  const real = settled(input);
  if (!real)
    return { verdict: 'open', ...about, why: `The solver named an input that cannot exist${settled.why ? `, as far as is known: ${settled.why}` : ''}` }; // prettier-ignore
  const [x, y] = [given(a, real, kinds), given(b, real, kinds)];
  if (isEqual(x, y))
    return { verdict: 'open', ...about, why: 'The solver named an input for which they do not differ here, so its question was wrong' }; // prettier-ignore
  if (readings.doubt) return { verdict: 'open', ...about, why: readings.doubt };
  return { verdict: 'refuted', ...about, by: 'the solver Z3', counter: simplest(a, b, kinds, input, settled) };
}
function fromBits(bits, kind) {
  if (kind === 'bool') return bits === true;
  if (kind === 'i64' || kind === 'u64') return kind === 'i64' ? BigInt.asIntN(64, bits) : bits;
  return kind === 'i32' ? Number(BigInt.asIntN(32, bits)) : Number(bits);
}

/** The formula with its unknown values as plain names, which reads the same and is quicker to calculate. */
export function withNames(f, kinds) {
  const unknown = unknownsOf([f], kinds);
  const visit = (g) => {
    const key = text(g);
    if (unknown.has(key)) return ['var', key];
    return inside(g).length ? [g[0], ...g.slice(1).map((x) => (Array.isArray(x) ? visit(x) : x))] : g;
  };
  return visit(f);
}
