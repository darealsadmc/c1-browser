// Arguments nobody recorded: of the same kind as the recorded ones, and the same for every run of the benchmark.
import { randomFrom } from '../blind/random.js';

const LETTERS = 'abcxyzEFG0123459 ,.-é';
const LONGEST = 14;

function like(value, random) {
  if (typeof value === 'number') return random.below(Math.min(2000, 2 * Math.abs(value) + 9));
  if (typeof value === 'string') {
    return Array.from({ length: random.below(LONGEST) }, () => random.pick(LETTERS)).join('');
  }
  if (Array.isArray(value)) {
    const length = random.below(value.length + 3);
    return Array.from({ length }, () => like(random.pick(value.length ? value : [1]), random));
  }
  return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, like(held, random)]));
}

/** `count` lists of arguments that look like `args`. */
export function inputsLike(args, count, seed) {
  const random = randomFrom(seed);
  return Array.from({ length: count }, () => args.map((arg) => like(arg, random)));
}
