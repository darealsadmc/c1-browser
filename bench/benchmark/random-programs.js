// Small functions made at random, with a chosen number of places where the input decides the way. Known programs have
// few of these, and an analysis that only knows the ways it has seen looks better on them than it is.
import { randomFrom } from '../blind/random.js';

const NAMES = ['a', 'b', 'x', 'y', 'z'];
const NUMBERS = ['0', '1', '2', '7', '255', '65536', '0.5'];
const CALCULATIONS = ['+', '-', '*', '^', '&', '|', '<<', '>>', '>>>', '%'];
const COMPARISONS = ['<', '>', '<=', '>=', '===', '!=='];

/** { code, seen }: the source of `f(a, b, s, v)` with `choices` ifs, half of them inside a loop, and arguments. */
export function randomProgram(seed, choices) {
  const random = randomFrom(seed);
  const value = (depth = 0) => {
    const kind = random.below(depth > 1 ? 4 : 8);
    if (kind < 2) return random.pick(NAMES);
    if (kind === 2) return random.pick(NUMBERS);
    if (kind === 3) return random.pick(['s.length', 'v.length', 'v[x & 3]', 's.charCodeAt(y & 1)']);
    return `(${value(depth + 1)} ${random.pick(CALCULATIONS)} ${value(depth + 1)})`;
  };
  const change = () => `${random.pick(['x', 'y', 'z'])} ${random.pick(['=', '+=', '^='])} ${value()};`;
  const choice = () => {
    const test = `${random.pick(['a', 'b', 'x', 'y', 's.length'])} ${random.pick(COMPARISONS)} ${value(1)}`;
    return `if (${test}) { ${change()} } else { ${change()} }`;
  };
  const body = [change(), change()];
  for (let n = 0; n < choices; n++) {
    const isInLoop = n % 2 === 1;
    body.push(isInLoop ? `for (let i${n} = 0; i${n} < 4; i${n}++) { ${choice()} ${change()} }` : choice(), change());
  }
  const code = `function f(a, b, s, v) { let x = 1; let y = b; let z = 0; ${body.join(' ')} return x + ':' + y + ':' + z; }`;
  return { code, seen: [3 + random.below(90), 100 + random.below(90), 'hello', [5, 1000, 2, 77]] };
}
