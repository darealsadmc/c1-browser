// Which functions of a script only turn constants into texts. Obfuscated code keeps its texts and names encoded and
// calls such a function wherever one is used.
//
// A function counts if it was given nothing but plain values, always gave a text, the same one for the same values,
// and if whatever it changed was used by no other code. A cache of what was decoded already is fine.
//
// The numbers and texts of such a script often stand in one long list. It counts as a list of constants if nothing was
// written into it after the first time it was read and every place that reads it names the position in the code.
// A function that makes lists out of plain values in the same way, such as the pages of a program that is decoded piece
// by piece, is left out as well, and what it gives is known by what it was asked for.
//
// Asking whether an object that the script found by its name has a certain property says nothing if nobody ever wrote
// into that object: that is a disguise for true or false.
import { decodersFrom } from './core.js';
import { GivenValues } from './given-values.js';
import { begins, saysSo, withLimit } from './limit.js';
import { OwnConstants } from './own-constants.js';
import { isFixed, Ref, Shadow, stepsOf } from './shadow.js';

const CALLS = 8; // Fewer calls say too little: any function that makes a text looks like this once
const DIFFERENT = 4; // Different texts it gave
const REPEATED = 3; // Times the same was decoded with the same result
const POSITIONS = 8; // Different positions of a list of constants that were read
const READERS = 3; // Different functions that read it
const PART = 0.1; // Of all steps, for a function that was called less often
const WIDER = 4; // Times as many steps are looked at when too few of them were left
const ENOUGH = 0.5; // Of the steps that were asked for
const MANY = 20_000; // Different calls of one function that are kept

// What is known of every object, in one byte each: a large trace has millions of them.
const USED = 1; // By code that is no decoder
const CHANGED = 2; // By such code
const WRITTEN = 4; // By any code
const NO_LIST = 8; // Of constants
class Marks {
  #marks = new Uint8Array(1 << 16);
  has = (id, mark) => (this.#marks[id] & mark) !== 0;
  add(id, mark) {
    if (id >= this.#marks.length) {
      const more = new Uint8Array(Math.max(this.#marks.length * 2, id + 1));
      more.set(this.#marks);
      this.#marks = more;
    }
    this.#marks[id] |= mark;
  }
}

const isList = (v) => v instanceof Ref && /^(Array|typed)$/.test(v.what);
const isPlain = (v) => ['string', 'number', 'boolean', 'undefined'].includes(typeof v) || v === null;
const idOf = (code) => `${code.script}:${code.start}`;

// Arguments as the text of a list in JavaScript, so that they can be told apart and given again.
export const keyOf = (values) => `[${values.map(textOf).join()}]`;
function textOf(v) {
  if (typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0))) return Object.is(v, -0) ? '-0' : String(v);
  return v === undefined ? 'undefined' : JSON.stringify(v);
}

const cache = new WeakMap(); // Records -> { known: Map of steps -> what was found in them, search, seen: its steps }

// { numbers: Set of the functions, tables: Map "script:start" -> { name, script, start, end, isBusy, texts: Map
//   arguments -> text, earlier: the functions that ran, for each place that called it when it still gave other texts };
//   one that is not busy is only taken for a decoder because it shares something with one that is,
//   calls, definitions: what Shadow needs to leave them out, own: see src/own-constants.js,
//   lists: Set of the lists of constants, answers: Map "object property" -> true or false,
//   isWhole: the search came to the end of the trace, left: how many steps outside of `calls` it saw at most }.
// Up to `most` steps outside of what was found are looked at, for whoever does not look further either. What was found
// then holds for these steps: later ones can still show that a function is no decoder.
// core/src/walk/decoders.rs does the same, and is asked first. The search in here is only the way back.
export function decodersOf(records, most = Infinity) {
  if (!cache.has(records)) cache.set(records, { known: new Map(), search: null, seen: 0 });
  const kept = cache.get(records);
  const { known } = kept;
  if (known.has(Infinity)) return known.get(Infinity);
  if (!known.has(most)) {
    const found = inCore(records, most) ?? searchFor(records, most, kept);
    known.set(found.isWhole ? Infinity : most, found);
    if (found.isWhole) kept.search = null; // It holds as much as a whole walk does
    return found;
  }
  return known.get(most);
}
function inCore(records, most) {
  const before = begins('functions that decode texts, in Rust');
  saysSo();
  try {
    return decodersFrom(records, most);
  } finally {
    begins(before);
  }
}
// Where nearly all that runs decodes texts, the program itself can begin late. A trace that was looked at up to some
// step already is read on from there: `kept` holds how far.
function searchFor(records, most, kept) {
  if (!kept.search || kept.seen > most) Object.assign(kept, { search: searchIn(records), seen: 0 });
  for (let steps = most; ; steps *= WIDER) {
    const { search } = kept;
    kept.search = null; // One that ends in the middle of an instruction cannot read on
    const before = begins('functions that decode texts, in JavaScript');
    const found = withLimit(search.where, () => search.to(steps));
    begins(before);
    Object.assign(kept, { search, seen: steps });
    let left = steps;
    for (const range of found.calls.values()) left -= range.steps;
    if (found.isWhole || left >= most * ENOUGH) return { ...found, left };
  }
}
// Gives { to }: what was found up to so many steps. Asked again, it reads on.
function searchIn(records) {
  const functions = new Map(); // Number -> what it was given and gave
  const stacks = new Map(); // Which functions are running, as text -> { codes }
  // Place or object -> { used, changed }: Sets of stacks. Only those under which something runs that can still be a
  // decoder: what other code does is in `marks`, and for the variables of closures in `usedOutside`.
  const things = new Map();
  const usedOutside = new Set();
  const marks = new Marks();
  const lists = new Map(); // Number of an array -> { values, readers }, as long as it can be a list of constants
  const asked = new Map(); // Object -> Map property -> answer
  const none = { codes: new Set() };
  const inputs = new GivenValues();
  const own = new OwnConstants(inputs);
  let stack = none;
  let ending = -1; // The record in which the last function ended, and how many did in it
  let gone = 0;

  let refused = 0; // Functions that are known to be no decoders. Nothing makes them one again.
  const refuse = (f) => {
    if (!f.fits) return;
    refused++;
    f.fits = false;
    f.texts.clear();
    f.times.clear();
    f.lists.clear();
    f.ranges = [];
  };
  const canDecode = (s) => {
    if (s.checked !== refused) {
      s.checked = refused;
      s.answer = [...s.codes].some((c) => functions.get(c).fits);
    }
    return s.answer;
  };
  const note = ({ v }, key, how) => {
    if (!(v instanceof Ref)) return;
    const isScope = v.what === 'scope';
    if (how === 'changed' && !isScope) marks.add(v.id, WRITTEN);
    const id = isScope ? `${v.id}.${key.v}` : v.id;
    if (!canDecode(stack)) {
      if (!isScope) marks.add(v.id, how === 'used' ? USED : CHANGED);
      else if (how === 'used') usedOutside.add(id);
      return;
    }
    let thing = things.get(id);
    if (!thing) things.set(id, (thing = { used: new Set(), changed: new Set() }));
    thing[how].add(stack);
  };
  const under = (codes) => {
    const key = [...codes].sort((a, b) => a - b).join();
    if (!stacks.has(key)) stacks.set(key, { codes });
    return stacks.get(key);
  };
  const noList = (id) => {
    lists.delete(id);
    marks.add(id, NO_LIST);
  };
  const eyes = {
    at(steps, frame, instruction) {
      own.at(instruction, frame);
      inputs.at(steps, frame, instruction);
    },
    branch: (...what) => inputs.branch(...what),
    pick: (...what) => inputs.pick(...what),
    put: (...what) => inputs.put(...what),
    folded: (...what) => inputs.folded(...what),
    aged: (...what) => inputs.aged(...what),
    surprise: (...what) => own.surprise(...what),
    lost: () => own.lose(),
    call: (node) => own.call(node),
    enter(frame, caller, passed) {
      inputs.enter(frame, caller, passed);
      own.enter(passed);
      const { code } = frame;
      const above = caller?.stack ?? none;
      const f = functions.get(code.number) ?? {
        code,
        calls: 0,
        steps: 0,
        texts: new Map(),
        lists: new Set(), // Numbers of the lists it gave, if it gives lists
        times: new Map(),
        ranges: [],
        fits: true,
        callers: new Set(), // Stacks that called it since its texts are these, and those before
        before: new Set(),
        from: new Set(), // All stacks that called it
      };
      functions.set(code.number, f);
      const given = frame.given.slice(1);
      f.calls++;
      f.from.add(above);
      // Without a parameter there is nothing to decode.
      if (!given.length || !given.every(isPlain)) refuse(f);
      if (f.fits) {
        frame.key = keyOf(given);
        frame.isFixed = passed.slice(1).every(isFixed);
        frame.from = shadow.position;
        frame.began = shadow.steps;
        // What it was asked many times already is not followed again.
        const times = (f.times.get(frame.key) ?? 0) + 1;
        if (times > 1 || f.times.size < MANY) f.times.set(frame.key, times);
        if (times > REPEATED && f.texts.has(frame.key)) {
          frame.text = f.texts.get(frame.key);
          return;
        }
      }
      above.next ??= new Map();
      if (!above.next.has(code.number)) above.next.set(code.number, under(new Set([...above.codes, code.number])));
      stack = frame.stack = above.next.get(code.number);
    },
    glanced: ({ code, isFixed: fixed }, range) => {
      if (fixed) functions.get(code.number).ranges.push(range);
    },
    leave(frame, caller) {
      inputs.leave(frame, caller);
      stack = caller?.stack ?? none;
      const { isGhost = false } = frame; // V8 counts it later
      if (!isGhost) gone = shadow.position === ending ? gone + 1 : 1;
      ending = shadow.position;
      const f = functions.get(frame.code.number);
      if (!f.fits) return;
      const text = frame.last?.name === 'Return' ? frame.acc.v : undefined;
      const steps = shadow.steps - frame.began;
      const range = { from: frame.from, to: ending, gone: isGhost ? 0 : gone, isGhost, steps };
      f.steps += range.steps;
      if (isList(text) && !f.texts.size) {
        // One that was there before belongs to somebody else.
        if (!f.lists.has(text.id) && text.id <= frame.newest) {
          refuse(f);
          return;
        }
        f.lists.add(text.id);
        f.ranges.push({ ...range, list: text });
        return;
      }
      if (typeof text !== 'string' || f.lists.size) {
        refuse(f);
        return;
      }
      // Some scripts first bring their list of texts into the right order. What was decoded before that is no constant.
      if (f.texts.has(frame.key) && f.texts.get(frame.key) !== text) {
        for (const s of f.callers) f.before.add(s);
        f.callers.clear();
        f.texts.clear();
        f.times.clear();
        f.ranges.length = 0;
        f.calls = 1;
      }
      f.callers.add(stack);
      if (f.texts.size < MANY) f.texts.set(frame.key, text);
      if (frame.isFixed) f.ranges.push({ ...range, text });
    },
    touch: (object, key) => note(object, key, 'used'),
    write: (cell, node, object, key) => {
      inputs.write(cell, node, object);
      own.write(node, object, key);
      if (lists.has(object.v?.id)) noList(object.v.id);
      note(object, key, 'changed');
    },
    load(node, object, key) {
      inputs.load(node, object);
      own.load(node, object, key);
      const { v: list } = object;
      if (!(list instanceof Ref) || list.what !== 'Array' || marks.has(list.id, NO_LIST)) return;
      if (!lists.has(list.id)) lists.set(list.id, { values: new Map(), readers: new Set() });
      const { values, readers } = lists.get(list.id);
      if (key.v === 'length') return;
      readers.add([...stack.codes].at(-1));
      const moved = values.has(key.v) && !Object.is(values.get(key.v), node.v);
      if (!isFixed(key) || moved) noList(list.id);
      else values.set(key.v, node.v);
    },
    asked({ args: [key, object], v }) {
      const isNamed = object.op === 'cell' && object.args[0].v?.what === 'scope';
      if (!isNamed || !(object.v instanceof Ref)) return;
      if (!asked.has(object.v.id)) asked.set(object.v.id, new Map());
      asked.get(object.v.id).set(key.v, v);
    },
    head: () => shadow.cut(),
  };
  const shadow = new Shadow(records, eyes);
  own.watch(shadow, records);
  inputs.watch(shadow);
  const bytes = stepsOf(records);
  const to = (most) => {
    shadow.run(bytes, most, shadow.next);
    return {
      isWhole: shadow.steps < most,
      ...foundIn({ functions, things, usedOutside, marks, lists, asked, own, shadow }),
    };
  };
  return { to, where: () => shadow.where };
}
function foundIn({ functions, things, usedOutside, marks, lists, asked, own, shadow }) {
  // What one of them changes may only be used while one of them runs.
  const able = new Set(
    [...functions].filter(([, f]) => f.fits && (f.texts.size || f.lists.size)).map(([number]) => number),
  );
  const inside = (s) => [...s.codes].some((c) => able.has(c));
  // The lists that it gave are there for others, but only it may write into them.
  const isAlone = (c) => (id) =>
    !marks.has(id, CHANGED) && [...(things.get(id)?.changed ?? [])].every((s) => s.codes.has(c));
  for (const c of [...able]) if (![...functions.get(c).lists].every(isAlone(c))) able.delete(c);
  const given = new Set([...able].flatMap((c) => [...functions.get(c).lists]));
  const isOutside = (id) => (typeof id === 'string' ? usedOutside.has(id) : marks.has(id, USED));
  const changed = [];
  for (const [id, { used, changed: by }] of things)
    if (!given.has(id) && [...by].some(inside)) changed.push({ used, changed: by, outside: isOutside(id) });
  for (let before = Infinity; able.size < before;) {
    before = able.size;
    for (const t of changed) {
      if (!t.outside && [...t.used].every(inside)) continue;
      for (const s of t.changed) for (const c of s.codes) able.delete(c);
    }
  }
  const isBusy = ({ calls, texts, lists }) =>
    calls >= CALLS && (lists.size > 0 || new Set(texts.values()).size >= DIFFERENT);
  const numbers = new Set([...able].filter((n) => isBusy(functions.get(n))));
  // One that was called less often is taken for the same if it works with something that these change, or with a helper
  // that only decoders call. A script can also have a copy in each of its functions, and most are hardly used.
  const busy = (s) => [...s.codes].some((c) => numbers.has(c));
  const shared = changed.filter((t) => [...t.changed].some(busy)).flatMap((t) => [...t.used]);
  for (const [helper, { from }] of functions)
    if (!able.has(helper) && [...from].every(inside) && [...from].some(busy)) shared.push(...from);
  const shapeOf = (n) => Array.from(functions.get(n).code.at.values(), ({ name }) => name).join();
  const shapes = new Set([...numbers].map(shapeOf));
  // One around everything else is the program itself, not a part of the disguise.
  const isPart = (c) => functions.get(c).steps < shadow.steps * PART;
  for (const s of shared) for (const c of s.codes) if (able.has(c) && isPart(c)) numbers.add(c);
  for (const c of able) if (!numbers.has(c) && shapes.has(shapeOf(c))) numbers.add(c);
  const tables = new Map();
  const placesOf = (s) => [...s.codes].map((c) => functions.get(c).code);
  for (const n of numbers) {
    const { code, texts, before } = functions.get(n);
    if (!texts.size) continue; // It gives lists
    const { name, script, start, end } = code;
    const earlier = [...before].map(placesOf);
    tables.set(idOf(code), {
      name,
      script,
      start,
      end,
      texts: new Map(texts),
      earlier,
      isBusy: isBusy(functions.get(n)),
    });
  }
  const isConstants = (l) => l.values.size >= POSITIONS && l.readers.size >= READERS;
  return {
    numbers,
    tables,
    calls: outermost([...numbers].flatMap((n) => functions.get(n).ranges)),
    definitions: shadow.defined.slice(),
    own: own.found,
    lists: new Set([...lists].filter(([, l]) => isConstants(l)).map(([id]) => id)),
    answers: new Map(
      [...asked]
        .filter(([id]) => !marks.has(id, WRITTEN))
        .flatMap(([id, answers]) => [...answers].map(([key, answer]) => [`${id} ${key}`, answer])),
    ),
  };
}
// Ranges of the recording that lie in no other one: Map beginning -> range.
function outermost(ranges) {
  const out = new Map();
  let until = -1;
  for (const r of ranges.sort((a, b) => a.from - b.from || b.steps - a.steps)) {
    if (r.from < until) continue;
    out.set(r.from, r);
    until = r.to;
  }
  return out;
}
/** The same search without the core, to compare both. */
export const inJavaScript = (records, most = Infinity) =>
  searchFor(records, most, { known: new Map(), search: null, seen: 0 });
