// The numbers of a run of the benchmark under fixed names, and what changed between two runs.

/** What the answer of a decompiled program can be. `broken`: it threw an error or did not end. */
export const ANSWERS = ['right', 'wrong', 'broken', 'unknown'];

const DISPATCHER = { none: 0, wrong: 0, partly: 1, right: 2 };
// Which way is better: 1 more, -1 less, 0 neither.
const BETTER = [
  [/ dispatcher$/, 1],
  [/ found$/, 1],
  [/ (elsewhere|missed)$/, -1],
  [/ formulas (right)$/, 1],
  [/ (formulas|answers) wrong$/, -1],
  [/ broken$/, -1],
  [/ (formulas|answers) unknown$/, -1],
  [/ answers right$/, 1],
  [/ fresh (on|off) right$/, 1],
  [/ fresh (on|off) (wrong|unknown)$/, -1],
  [/ says\d (state|explained|known|same)$/, 1],
  [/ says\d (assumed|missing)$/, -1],
  [/ values odd$/, -1],
  [/ values compared$/, 1],
  [/ seconds$/, -1],
  [/ megabytes$/, -1],
];
// Time and memory are never the same twice. Only a large difference is a change.
const TIMED = { seconds: { share: 1.5, least: 3 }, megabytes: { share: 1.3, least: 80 } };
// Longer code can be worse to read or say more than before, so it is no fault, but somebody has to look at it.
const NOISE = { ...TIMED, lines: { share: 1.5, least: 20 } };
// What the analysis says about itself, see says.js
const SAID = ['state', 'steps', 'explained', 'opcodes', 'known', 'instructions', 'missing', 'assumed', 'tried', 'same'];

/** { 'part case layer name': number } */
export function numbersOf(results) {
  const numbers = {};
  for (const {
    name,
    part,
    layers = [],
    program,
    fresh,
    says = [],
    values,
    lines,
    code,
    seconds,
    megabytes,
    failed,
  } of results) {
    const put = (what, value) => {
      if (value !== undefined) numbers[`${part} ${name} ${what}`] = value;
    };
    put('failed', failed ? 1 : 0);
    layers.forEach((layer, n) => {
      const own = `layer${n + 1}`;
      put(`${own} dispatcher`, DISPATCHER[layer.dispatcher]);
      put(`${own} instructions`, layer.instructions);
      put(`${own} found`, layer.found);
      put(`${own} elsewhere`, layer.elsewhere);
      put(`${own} missed`, layer.missed);
      for (const [verdict, count] of Object.entries(layer.formulas)) put(`${own} formulas ${verdict}`, count);
    });
    if (program) for (const verdict of ANSWERS) put(`answers ${verdict}`, program[verdict]);
    if (fresh) {
      put('fresh inputs', fresh.inputs);
      for (const [count, stay] of Object.entries(fresh.stay)) put(`fresh stay${count}`, stay);
      for (const where of ['on', 'off']) {
        for (const verdict of ANSWERS) put(`fresh ${where} ${verdict}`, fresh[where][verdict]);
      }
    }
    if (failed) continue;
    says.forEach((layer, n) => {
      for (const what of SAID) put(`says${n + 1} ${what}`, layer[what]);
    });
    if (values) for (const what of ['odd', 'compared']) put(`values ${what}`, values[what]);
    if (lines !== undefined) put('lines', lines);
    if (code !== undefined) put('code', code);
    put('seconds', seconds);
    put('megabytes', megabytes);
  }
  return numbers;
}

const caseOf = (key) => key.split(' ').slice(0, 2).join(' ');

/**
 * Formulas and answers that are wrong and were given like right ones: { total, cases: [{ name, count, known, ran }] }.
 * Only stopping, or showing no program, counts as doubt; a remark beside a wrong answer does not. `before` has the
 * numbers of all cases, and those that ran `now` replace theirs.
 */
export const wrongWithoutDoubt = (before, now) => faults(/ wrong$/, before, now);
/** The same of answers that did not come, because the decompiled program threw an error or did not end. */
export const brokenPrograms = (before, now) => faults(/ broken$/, before, now);

function faults(kind, before, now) {
  const countsOf = (numbers) => {
    const counts = {};
    for (const [key, value] of Object.entries(numbers)) {
      if (kind.test(key)) counts[caseOf(key)] = (counts[caseOf(key)] ?? 0) + value;
    }
    return counts;
  };
  const [known, mine] = [countsOf(before), countsOf(now)];
  const cases = Object.entries({ ...known, ...mine })
    .filter(([, count]) => count)
    .map(([name, count]) => ({ name, count, known: known[name] ?? 0, ran: name in mine }));
  return { total: cases.reduce((sum, { count }) => sum + count, 0), cases };
}

function isNoise(name, before, now) {
  const limit = NOISE[name.split(' ').at(-1)];
  if (!limit) return false;
  const [small, large] = [Math.min(before, now), Math.max(before, now)];
  return large - small < limit.least || large < small * limit.share;
}

/** { lines, worse }: one line for each number that changed, the worse ones first. Only cases of both runs count. */
export function changesSince(before, now, { isTimed = true } = {}) {
  const ran = new Set(Object.keys(now).map(caseOf));
  const rows = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
    const isTime = Object.hasOwn(TIMED, key.split(' ').at(-1));
    // What failed has no time.
    if (!ran.has(caseOf(key)) || (isTime && (!isTimed || !(key in now)))) continue;
    if (!(key in before)) {
      if (key.endsWith(' failed')) rows.push({ sign: 0, text: `new      ${caseOf(key)}` });
      continue;
    }
    const [old, value] = [before[key], now[key] ?? 0];
    if (old === value || isNoise(key, old, value)) continue;
    const direction = key.endsWith(' failed') ? -1 : (BETTER.find(([pattern]) => pattern.test(key))?.[1] ?? 0);
    const sign = Math.sign(value - old) * direction;
    const word = { 1: 'better', '-1': 'WORSE', 0: 'changed' }[sign];
    const said = key.endsWith(' code') ? 'another text' : `${old} -> ${value}`;
    rows.push({ sign, text: `${word.padEnd(8)} ${key}: ${said}` });
  }
  rows.sort((a, b) => a.sign - b.sign);
  return { lines: rows.map(({ text }) => text), worse: rows.some(({ sign }) => sign < 0) };
}
