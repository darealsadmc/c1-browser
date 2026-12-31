// Instructions that nobody thought of: some statements of JavaScript at random make one instruction of a small VM. The
// program that the decompiler writes for it has to give what the script gives, also for inputs that were not recorded.
// A verdict of "checked" for a program that does not is the worst fault there is, and most of those that came back
// after a repair were combinations like these.
//
//    node bench/mixed/index.js                  50 seconds of new ones
//    node bench/mixed/index.js 300              seconds
//    node bench/mixed/index.js =17 =4021        these again, by the number that was printed
//
// It ends with 1 when a program was wrong. Each wrong one is made smaller as long as it stays wrong.
import path from 'node:path';
import { answer, KINDS, read, runs } from '../../test/one-instruction.js';

const RECORDED = [[5, 12, 7, 30], 6, 11];
const OTHERS = [
  [[1, 2, 3], 2, 0],
  [[8], 7, 9],
  [[], 3, 1],
  [[4, 4, 1, 0, 2, 9], 0, 1],
  [[-3, 40, 6, 6], 12, 5],
];
const SURE = new Set(['checked', 'fits']);
const MOST_STATEMENTS = 5;
// Numbers from here on also make texts of lists in other lists. Those below give what they always gave.
const WITH_TEXTS = 1e9;

/** Numbers that are the same for the same seed. */
function chance(seed) {
  let state = seed + 0x9e3779b9;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let z = Math.imul(state ^ (state >>> 15), 1 | state);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 2 ** 32;
  };
  return { below: (n) => Math.floor(next() * n), one: (list) => list[Math.floor(next() * list.length)] };
}

/** The statements of one instruction: { lines, end }. Any line can go as long as nothing names what it made. */
export function statementsOf(seed) {
  const { below, one } = chance(seed);
  const [lists, objects, numbers] = [['x'], [], ['y']];
  let made = 0;
  const small = () => String(below(6));
  const simple = () =>
    one([small, () => one(numbers), () => `${one(lists)}.length`, () => `${one(lists)}[${below(3)}]`])();
  const NUMBERS = [
    simple,
    simple,
    () => `(${simple()} ${one(['+', '-', '*', '&', '^', '|', '%'])} ${simple()})`,
    () => `(${simple()} ${one(['<', '>', '===', '<='])} ${simple()} ? ${simple()} : ${simple()})`,
    () => `Math.${one(['max', 'min'])}(${simple()}, ${simple()})`,
    () => `${one(lists)}.at(-1)`,
    () => `${one(lists)}.indexOf(${simple()})`,
    () => `plus(${simple()})`,
    () => (objects.length ? `${one(objects)}.${one(['a', 'b'])}` : simple()),
    () => (objects.length ? `('${one(['a', 'b'])}' in ${one(objects)} ? 1 : ${small()})` : simple()),
    () => (objects.length ? `Object.keys(${one(objects)}).length` : simple()),
  ];
  const number = () => one(NUMBERS)();
  const LISTS = [
    () => `[...${one(lists)}, ${number()}]`,
    () => `[${number()}, ...${one(lists)}]`,
    () => `[${number()}, ${number()}]`,
    () => `${one(lists)}.slice(${below(3)})`,
    () => `${one(lists)}.concat([${number()}])`,
    () => `${one(lists)}.map((v) => v ${one(['+', '*'])} ${simple()})`,
    () => `${one(lists)}.filter((v) => v > ${simple()})`,
  ];
  const CHANGES = [
    () => `${one(lists)}.push(${number()});`,
    () => `${one(lists)}.unshift(${number()});`,
    () => `${one(lists)}.${one(['pop', 'shift', 'reverse'])}();`,
    () => `${one(lists)}.splice(${below(3)}, ${below(2)}, ${number()});`,
    () => `${one(lists)}[${below(4)}] = ${number()};`,
    () => (objects.length ? `${one(objects)}.${one(['a', 'b'])} = ${number()};` : `${one(lists)}.push(${number()});`),
    () => (objects.length ? `delete ${one(objects)}.a;` : `${one(lists)}.pop();`),
  ];
  // What is made can only be named behind it.
  const newOne = (names, sort, value) => {
    const line = `const ${sort}${made} = ${value};`;
    names.push(`${sort}${made++}`);
    return line;
  };
  const change = () => one(CHANGES)();
  const STATEMENTS = [
    change,
    change,
    () => newOne(lists, 'q', one(LISTS)()),
    () => newOne(objects, 'o', `{ ${one(['a', 'b'])}: ${number()} }`),
    () => newOne(numbers, 'n', number()),
    () => `if (${simple()} ${one(['<', '>', '==='])} ${simple()}) { ${change()} } else { ${change()} }`,
    () => `if (${simple()} > ${simple()}) { ${change()} }`,
    () => `for (const v of ${one(lists)}.slice()) ${one(lists)}[0] = ${one(lists)}[0] + v;`,
  ];
  const texts = [];
  if (seed >= WITH_TEXTS) {
    const text = () => {
      const whole = one([`[${one(lists)}]`, `{ v: ${one(lists)} }`, `[[${one(lists)}], ${number()}]`]);
      return one([`JSON.stringify(${whole})`, `String([${one(lists)}, ${number()}])`, `[${one(lists)}, [1]].join()`]);
    };
    STATEMENTS.push(change, () => newOne(texts, 's', text()));
  }
  const lines = Array.from({ length: 1 + below(MOST_STATEMENTS) }, () => one(STATEMENTS)());
  const first = texts.length ? `${one(texts)} +` : `${number()} ${one(['+', '*', '-'])}`;
  return { lines, end: `r[t] = ${first} ${number()};` };
}

/** What became of one instruction: { is, state, why }. `doubted`: right for each input, but C1 does not say so. */
async function tried(body, kind) {
  const source = KINDS[kind](body, '');
  try {
    for (const inputs of [RECORDED, ...OTHERS]) answer(source, inputs);
  } catch {
    return { is: 'nothing' }; // Such as a name that is used before it is made
  }
  const vm = await read(source, RECORDED);
  const { state } = vm;
  const isSure = SURE.has(state);
  if (!vm.made) return { is: 'unknown', state };
  for (const inputs of [RECORDED, ...OTHERS]) {
    const should = answer(source, inputs);
    let gave;
    try {
      gave = runs(vm, inputs, RECORDED);
    } catch (e) {
      if (inputs !== RECORDED && /never went/.test(e.message)) continue; // It says that nobody recorded this way
      gave = `${e.name}: ${e.message}`;
    }
    if (gave === should) continue;
    if (!isSure) return { is: 'unknown', state };
    return { is: 'wrong', why: `${state}, ${JSON.stringify(inputs)}: ${gave} and not ${should}` };
  }
  return isSure ? { is: 'right' } : { is: 'doubted', state, why: String(vm.why?.[0] ?? '') };
}

/** The fewest statements that are still wrong. */
async function smaller({ lines, end }, kind) {
  let left = lines;
  for (let n = left.length - 1; n >= 0; n--) {
    const without = left.filter((_, i) => i !== n);
    if ((await tried([...without, end].join(' '), kind)).is === 'wrong') left = without;
  }
  return [...left, end].join(' ');
}

async function one(seed) {
  const kind = Object.keys(KINDS)[seed % 2];
  const all = statementsOf(seed);
  const found = await tried([...all.lines, all.end].join(' '), kind);
  if (found.is === 'wrong') {
    console.log(`=${seed} is wrong: ${found.why}`); // What follows can take long or fail
    const body = await smaller(all, kind);
    console.log(`WRONG =${seed} (${kind}): ${body}\n    ${(await tried(body, kind)).why}`);
  }
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2);
  const again = args.filter((a) => a.startsWith('=')).map((a) => Number(a.slice(1)));
  const until = performance.now() + 1000 * Number(args.find((a) => /^\d+$/.test(a)) ?? 50);
  const counts = { right: 0, doubted: 0, unknown: 0, wrong: 0, nothing: 0 };
  const [states, reasons] = [{}, {}];
  const count = ({ is, state, why }) => {
    counts[is]++;
    if (is === 'unknown') states[state] = (states[state] ?? 0) + 1;
    if (is !== 'doubted') return;
    const reason = `${state}: ${why.replace(/\d+/g, 'N').slice(0, 160)}`;
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  };
  for (const seed of again) {
    const { lines, end } = statementsOf(seed);
    console.log(`=${seed}: ${[...lines, end].join(' ')}`);
    count(await one(seed));
  }
  // New ones each time: what was right once says nothing more.
  for (let seed = Date.now() % (2 * WITH_TEXTS); !again.length && performance.now() < until; seed++)
    count(await one(seed));
  const { right, doubted, unknown, wrong } = counts;
  for (const [reason, n] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) console.log(`${n} doubted, ${reason}`);
  console.log(
    `${right} right, ${doubted} right but doubted, ${unknown} not known ${JSON.stringify(states)}, ${wrong} WRONG`,
  );
  process.exitCode = wrong ? 1 : 0;
}
