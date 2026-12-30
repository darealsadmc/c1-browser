// Other inputs for a program that was recorded with one: chosen for the values at which a wrong formula shows itself,
// and always the same ones. Each is a list of changes: { path, value }, or { path, length } for a list.
import { randomFrom } from './chosen-inputs.js';

const SEED = 0x54524941;
const ALONE = 12; // Values that are changed one at a time
const PAIRS = 10;
const TOGETHER = 60; // Inputs with everything changed at once
const MOST_COMPARED = 24;
const MOST_ENTRIES = 64; // Of one list that is filled

// Where 8, 16 and 32 bits end, what has a sign, what is no whole number, and what is no number.
const NUMBERS = [
  ...[0, 1, 2, -1, 127, 128, 255, 256, 257, -128, -129, 32767, 32768, 65535, 65536, -32768],
  ...[2147483647, 2147483648, -2147483648, -2147483649, 4294967295, 4294967296, 2 ** 53, -0, 0.5, -1.5, 3.7, NaN],
  ...['1', '', 'a', undefined, null, true],
];
const TEXTS = ['', 'a', '1', '10', 'é', '€', '😀', '\0', 'a longer text with 12 numbers', 1, 0, undefined];
const LETTERS = 'abzAZ019 .é€';

const isNumber = (v) => typeof v === 'number';
const near = (v) => [v + 1, v - 1, v + 256, v + 65536, v + 2 ** 32, -v, v + 0.5, String(v)];
function around(v) {
  if (isNumber(v)) return [...near(v), ...NUMBERS];
  if (typeof v === 'string') {
    const other = v.replace(/^./s, (c) => (c === 'b' ? 'c' : 'b'));
    return [other, `${v}a`, v.slice(0, -1), v.slice(1), [...v].reverse().join(''), v.toUpperCase(), ...TEXTS];
  }
  if (typeof v === 'boolean') return [!v, 0, 1, 'a', undefined];
  if (typeof v === 'bigint') return [v + 1n, v - 1n, -v, 0n, 1n << 32n, 1n << 64n];
  return [0, 1, 'a', true, null, undefined];
}
// There is little around a value that is no number and no text, and eight others have to stay on the recorded ways. So
// there are eight here that count as true, and all six that do not, apart from 0n.
const isBare = (v) => typeof v === 'boolean' || v === null || v === undefined;
const others = (v) => [
  ...around(v),
  ...(isBare(v) ? [2, '0', -1, 0.5, 256, '10', NaN, '', -0, false, true, null] : []),
];

class Choice {
  constructor(seed) {
    this.next = randomFrom(seed);
  }
  below(n) {
    return this.next() % n;
  }
  one(list) {
    return list[this.below(list.length)];
  }
  // One of the same kind, mostly small, so that it has a chance to stay on the recorded way.
  like(v) {
    if (isNumber(v)) {
      const most = this.one([4, 16, Math.max(2, 2 * Math.abs(Math.trunc(v)) + 2), 256, 65536]);
      const whole = Number.isFinite(most) ? this.below(Math.min(most, 2 ** 31)) : this.below(256);
      return this.below(4) ? whole : this.one([v + whole, v - whole, -whole]);
    }
    if (typeof v === 'string')
      return Array.from({ length: this.below(3) ? v.length : this.below(v.length + 4) }, () =>
        this.one([...LETTERS]),
      ).join('');
    return this.one(around(v));
  }
}

const same = (a, b) => a.length === b.length && a.every((x, n) => String(x) === String(b[n]));
const isDirectlyIn = (path, list) => path.length === list.length + 1 && same(path.slice(0, -1), list);

const isIn = (path, list) => path.length > list.length && same(path.slice(0, list.length), list);

const PLAIN = String.raw`(-?\d[\w.]*|"(?:[^"\\]|\\.)*")`; // A number or a text in the code of a program
const COMPARED = new RegExp(
  String.raw`(?<![\w.$"])${PLAIN} (?:[=!]==?|[<>]=?) |(?: [=!]==?| [<>]=?) ${PLAIN}(?! ?[-+*/%&|^])`,
  'g',
);
/** The numbers and texts that the code of a program compares something with, and the numbers beside them. */
export function comparedIn(code) {
  const found = new Set();
  for (const [, left, right] of code.matchAll(COMPARED)) {
    const text = left ?? right;
    const v = text.startsWith('"') ? JSON.parse(text) : Number(text);
    if (typeof v === 'string') found.add(v);
    else if (Number.isFinite(v)) for (const n of [v, v + 1, v - 1]) found.add(n);
    if (found.size >= MOST_COMPARED) break;
  }
  return [...found];
}

/**
 * `inputs` and `lists` are those of src/trial-entry.js, `compared` what comparedIn() gives. The first one changes
 * nothing. At most `most` of them, without numbers beyond `largest`.
 */
export function changesFor({ inputs, lists, compared = [], largest = Infinity }, most) {
  const random = new Choice(SEED);
  const out = [[]];
  const known = new Set(['[]']);
  const isLarge = ({ value: v }) => (isNumber(v) || typeof v === 'bigint') && (v > largest || v < -largest);
  const add = (changes) => {
    if (changes.some(isLarge)) return;
    const key = JSON.stringify(
      changes.map(({ path, value, length }) => [
        path.map(String),
        length,
        typeof value,
        Object.is(value, -0) ? '-0' : String(value),
      ]),
    );
    if (!known.has(key)) out.push(changes);
    known.add(key);
  };
  // The length of a list changes with its entries and not alone: a list that says 1 and holds 4 is no input.
  const isLength = (path) => path.at(-1) === 'length' && lists.some((list) => isDirectlyIn(path, list.path));
  const own = inputs.filter(({ path }) => !isLength(path));
  // Among many, those that were not there stay so while the others change, or most inputs would leave the known ways.
  const isMissing = ({ value }) => value === undefined && inputs.length >= ALONE;
  const plain = own.filter((one) => !isMissing(one));
  const missing = own.filter(isMissing).slice(0, ALONE);
  const alone = plain.slice(0, ALONE);
  // By turns, so that a limit takes something of each away and not all of the last one.
  const each = [...alone, ...missing].map(({ path, value }) =>
    [...compared, ...others(value)].map((v) => [{ path, value: v }]),
  );
  const pairs = alone.slice(0, PAIRS).flatMap((a, n) =>
    alone.slice(n + 1, PAIRS).flatMap((b) => {
      const equal = [[{ path: b.path, value: a.value }], [{ path: a.path, value: b.value }]];
      const [x, y] = [random.like(a.value), random.like(b.value)];
      const both = (p, q) => [
        { path: a.path, value: p },
        { path: b.path, value: q },
      ];
      return Object.is(a.value, b.value) ? [both(x, x), both(x, y), both(y, y)] : [...equal, both(x, x), both(y, x)];
    }),
  );
  const mixed = Array.from({ length: TOGETHER }, () =>
    plain.map(({ path, value }) => ({ path, value: random.like(value) })),
  );
  // Everything at once and small: that has the best chance to stay on the recorded way with every input changed.
  const small = [1, 2, 3, 5].map((by) =>
    plain.map(({ path, value }) => ({ path, value: isNumber(value) ? value + by : random.like(value) })),
  );
  const alike = [1, 7].map((v) =>
    plain.map(({ path, value }) => ({ path, value: isNumber(value) ? v : random.like(value) })),
  );
  const sized = lists.flatMap((list) => {
    const inside = plain.filter(({ path }) => isDirectlyIn(path, list.path));
    const beside = plain.filter(({ path }) => !isIn(path, list.path));
    const example = inside.length ? inside : [{ value: 1 }];
    const filled = (length) => [
      { path: list.path, length },
      ...Array.from({ length: Math.min(length, MOST_ENTRIES) }, (_, n) => ({
        path: [...list.path, String(n)],
        value: random.like(random.one(example).value),
      })),
    ];
    const all = (length) => [
      ...filled(length),
      ...beside.map(({ path, value }) => ({ path, value: random.like(value) })),
    ];
    const { length: long } = list;
    const longer = { path: [...list.path, String(long)], value: random.like(random.one(example).value) };
    return [
      [{ path: list.path, length: 0 }],
      [{ path: list.path, length: Math.max(0, long - 1) }],
      [{ path: list.path, length: long + 1 }, longer],
      filled(long),
      filled(long),
      filled(long + 1),
      filled(2 * long + 1),
      filled(1),
      ...[2, 3, long + 2, 1, 4, long + 1, 2, long + 3].map(all),
    ];
  });
  const kinds = [small, alike, mixed, pairs, sized, ...each];
  for (let n = 0; kinds.some((k) => n < k.length); n++) for (const k of kinds) if (n < k.length) add(k[n]);
  return out.slice(0, most);
}

/** What stands at a path after the changes: a list that became shorter has nothing there. */
export function valueAt(path, value, changes) {
  const cut = changes.find((c) => c.length !== undefined && isIn(path, c.path));
  const key = cut && path[cut.path.length];
  if (cut && key === 'length') return cut.length;
  const own = changes.find((c) => c.length === undefined && same(c.path, path));
  if (own) return own.value;
  return cut && Number(key) >= cut.length ? undefined : value;
}
/** Whether something else stands there. */
export const isChanged = (path, value, changes) => !Object.is(valueAt(path, value, changes), value);
