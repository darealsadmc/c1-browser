// Judges proposed code by what src/locked-run.js says about each recorded payload. Pure.
import { parsedJson } from './exact-json.js';

const BYTES = '\0bytes';
const SHORT = 8; // Characters. A shorter text is in a recording by accident.
const AROUND = 24;
const MOST_FIELDS = 5000; // That are kept
const ONCE = 200; // What it was before, without a word about the others

const isBytes = (x) => Object.hasOwn(x, BYTES);

/** Every value in a decoded thing with the way to it, numbers of a list as *. */
export function* leavesOf(value, at = '') {
  if (value === null || typeof value !== 'object' || isBytes(value)) {
    yield [at, value];
    return;
  }
  for (const [key, x] of Object.entries(value)) {
    const name = Array.isArray(value) ? '*' : key;
    yield* leavesOf(x, at ? `${at}.${name}` : name);
  }
}
const textIn = (value) => {
  if (typeof value === 'string') return value;
  return value !== null && typeof value === 'object' && isBytes(value) ? value[BYTES] : undefined;
};
const kindOf = (value) => {
  if (value === null) return 'null';
  return typeof value === 'object' ? 'bytes' : typeof value;
};

/** Where two texts part: { at, recorded, gave }, or null when they are the same. */
export function firstDifference(recorded, gave) {
  if (recorded === gave) return null;
  let at = 0;
  while (at < recorded.length && recorded[at] === gave[at]) at++;
  const part = (text) => text.slice(Math.max(0, at - AROUND), at + AROUND);
  return { at, recorded: part(recorded), gave: part(gave), lengths: [recorded.length, gave.length] };
}

// `said` are the words of the code and can hold a piece of the payload.
const failed = ({ isOver, steps, why: said, line }) => {
  if (isOver) return { why: `It was not done after ${steps - 1} steps` };
  return { why: 'It ended with an error', said, ...(line && { line }) };
};

function thereAndBack(payload, { encoded }) {
  if (!encoded) return null;
  if (encoded.value === undefined) return failed(encoded);
  const back = textIn(parsedJson(encoded.value));
  if (back === undefined) return { why: 'encode gave neither a text nor bytes' };
  const parted = firstDifference(payload, back);
  return (
    parted && {
      why: 'encode does not give the recorded payload: first is what was recorded, second what it gave',
      ...parted,
    }
  );
}
function ownCheck(_, { checked }) {
  if (!checked || checked.value === 'true') return null;
  if (checked.value === undefined) return failed(checked);
  const said = parsedJson(checked.value);
  return { why: 'check did not give true', ...(typeof said === 'string' && { said: said.slice(0, 300) }) };
}
// In this order. Each gives null, or what is wrong.
const CHECKS = {
  runs: (_, { first }) => (first.value === undefined ? failed(first) : null),
  same_each_time: (_, { first, again }) => {
    const parted = firstDifference(first.value, again?.value ?? '');
    return parted && { why: 'Called again, alone and in another order, it gives something else', ...parted };
  },
  opens_it: (payload, { first }) => {
    if (payload.length < SHORT) return null;
    const isCopied = [...leavesOf(parsedJson(first.value))].some(([, x]) => textIn(x)?.includes(payload));
    return isCopied ? { why: 'The payload is in the result as it was, so nothing was decoded' } : null;
  },
  there_and_back: thereAndBack,
  own_check: ownCheck,
  same_fields: (_, { first }, rules) => (rules ? brokenRule(rules, parsedJson(first.value)) : null),
};

/** What is wrong with the answers to one payload: { check, why, ... }, { undecided: words }, or null for nothing. */
export function judged(input, answers, rules) {
  const { first, ends } = answers;
  const stopped = first?.stopped ?? ends?.stopped;
  if (stopped) return { undecided: `Ended in ${(ends ?? first).in}: ${stopped}` };
  if (!first) return { undecided: 'It did not come to this one' };
  for (const [check, look] of Object.entries(CHECKS)) {
    const wrong = look(textIn(input), answers, rules);
    if (wrong) return { check, ...wrong };
  }
  return null;
}

/**
 * The fields of all results: name -> { kinds, in: number of results that have it }, for `same_fields` later. `left`:
 * how many fields there were after the first `most`.
 */
export function rulesOf(values, most = MOST_FIELDS) {
  const fields = new Map();
  const left = new Set();
  for (const value of values) {
    const seen = new Map();
    for (const [name, x] of leavesOf(value)) {
      if (!seen.has(name)) seen.set(name, new Set());
      seen.get(name).add(kindOf(x));
    }
    for (const [name, kinds] of seen) {
      if (!fields.has(name) && fields.size >= most) {
        left.add(name);
        continue;
      }
      const known = fields.get(name) ?? { kinds: new Set(), in: 0 };
      kinds.forEach((k) => known.kinds.add(k));
      fields.set(name, { ...known, in: known.in + 1 });
    }
  }
  const plain = [...fields].map(([name, f]) => [name, { kinds: [...f.kinds].sort(), in: f.in }]);
  return { of: values.length, fields: Object.fromEntries(plain), left: left.size };
}
/** What `same_fields` did not look at, as words, or null. */
export function notCompared({ fields, left }) {
  if (left) return `${left} more fields were not kept, so they were not compared`;
  const isOld = left === undefined && Object.keys(fields).length === ONCE;
  return isOld ? `only the first ${ONCE} fields were kept, so others were not compared` : null;
}
// One result says nothing about what is always there.
const ENOUGH = 2;
function brokenRule({ of, fields }, value) {
  const now = rulesOf([value], Infinity).fields;
  for (const [field, { kinds, in: times }] of Object.entries(fields)) {
    // A field can be called constructor.
    const known = Object.hasOwn(now, field) ? now[field] : undefined;
    if (!known && times === of && of >= ENOUGH) return { field, why: 'A field that was always there is gone' };
    const other = known?.kinds.find((k) => !kinds.includes(k));
    if (other && of >= ENOUGH) return { field, why: `A field that was ${kinds.join(' or ')} is ${other} now` };
  }
  return null;
}

/** How much of a decoded value the page had as a text before: { whole, found, of }. `has(text)` asks the recording. */
export function seenBefore(value, has) {
  const texts = [...leavesOf(value)].map(([, x]) => textIn(x)).filter((x) => x?.length >= SHORT);
  const whole = textIn(value) ?? JSON.stringify(value);
  return { whole: whole.length >= SHORT && has(whole), found: texts.filter(has).length, of: texts.length };
}
