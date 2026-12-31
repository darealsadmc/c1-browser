// What a run of a VM left behind in the recording, and whether its decompiled program leaves the same when it runs with
// the recorded input. Formulas can fit every step of a loop that is no program at all, so this asks for the result.
import { NAMES_OF, NEEDS, peeled } from './peel.js';
import { isWriting, Ref } from './shadow.js';
import { isNoRoom } from './run-script.js';
import { isStandard } from './standard.js';
import { TURNS, withTurns } from './turns.js';

const MOST = 50_000; // Values that are compared, in all lists together
const LONG = 60; // Characters of a value in a message

// Functions of the language that give another answer each time, and what a browser adds.
const OUTSIDE =
  /\b(Date|random|performance|crypto|navigator|document|window|location|screen|localStorage|sessionStorage|fetch)\b/;

const literal = (v) => {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'bigint') return `${v}n`;
  return Object.is(v, -0) ? '-0' : String(v);
};
const isPlain = (v) => !(v instanceof Ref) && typeof v !== 'symbol';
const short = (text) => (text.length > LONG ? `${text.slice(0, LONG)}…` : text);

// Functions of the language that only read what they are given. After any other, such as splice or Object.assign, the
// recording does not say what a list or an object holds.
export const READS =
  /^(at|codePointAt|concat|entries|every|filter|find|findIndex|findLast|findLastIndex|flat|forEach|from|fromCharCode|get|getOwnPropertyNames|has|hasOwn|hasOwnProperty|includes|indexOf|isArray|join|keys|lastIndexOf|map|reduce|reduceRight|slice|some|String|stringify|subarray|toString|values|\w+Array)$/;

// What is known when a run is over:
//   cells    place -> value
//   seen     the places that were only read
//   changed  numbers of the objects that something changed without a word about what they hold now
//   gone     entries that lay behind the end when a list was made shorter
//   since    number of an object that shift() or its like changed -> the places in it that are known from later on
export function memoryAfter(lifted, run) {
  const [cells, seen, changed, gone, since] = [new Map(), new Set(), new Set(), new Set(), new Map()];
  const inside = lifted.steps.filter((s) => s.at >= run.from && s.at <= run.until).sort((a, b) => a.at - b.at);
  const laterOf = (place) => (since.size && place ? since.get(Number.parseInt(place, 10)) : undefined);
  const write = (place, v) => {
    const was = cells.get(place);
    cells.set(place, v);
    seen.delete(place);
    gone.delete(place);
    laterOf(place)?.add(place);
    // `list.length = 3`, as pop() does it.
    if (typeof v !== 'number' || !place?.endsWith('.length')) return;
    const list = place.slice(0, -'length'.length);
    for (let n = v; n < Math.min(was, v + MOST) || cells.has(`${list}${n}`); n++) gone.add(`${list}${n}`);
  };
  for (const { stretches } of inside) {
    for (const s of stretches) {
      for (const [place, v] of s.reads) {
        const later = laterOf(place);
        if (later ? later.has(place) : cells.has(place)) continue;
        cells.set(place, v);
        seen.add(place);
        later?.add(place);
      }
      for (const e of s.effects) {
        if (e.isUnnamed) changed.add(Number.parseInt(e.place, 10));
        else write(e.place, e.v);
      }
      for (const [place, v] of s.aside) write(place, v);
      for (const { f, v, callee, given = [] } of s.calls) {
        // A literal such as { a: 1 }: nothing says what it began with.
        if (f?.[0] === 'fresh' && f[1] === 'unknown' && v instanceof Ref) changed.add(v.id);
        // What functions of the script write is in `aside`.
        const isKnown = callee instanceof Ref && (callee.what === 'function' || READS.test(callee.about));
        if (isKnown) continue;
        for (const id of given) {
          changed.add(id);
          if (callee instanceof Ref && isWriting(callee.about)) since.set(id, new Set());
        }
      }
    }
  }
  return { cells, seen, changed, gone, since };
}
/** What the script read afterwards out of the memory of a run. */
export const leftBy = (run, cells) => [...run.outputs.keys()].map((place) => cells.get(place));

// The functions that the comparison uses inside of the V8 test program. Each gives what is wrong as a text, or null.
export const HELPERS = `
function said(at, what) { return at.replace('result', 'it') + ' is ' + what; }
function differs(is, was, at) {
  if (Object.is(is, was)) return null;
  let text = 'something else';
  try { text = String(is).slice(0, ${LONG}); } catch {}
  return said(at, text);
}
function kindOf(x) {
  if (x === null) return 'null';
  if (Array.isArray(x)) return 'Array';
  if (ArrayBuffer.isView(x) && !(x instanceof DataView)) return Object.prototype.toString.call(x).slice(8, -1);
  return typeof x;
}
function isOf(kind, x, at) { return kindOf(x) === kind ? null : said(at, 'of the kind ' + kindOf(x)); }
function lacks(x, key, at) { return x !== null && typeof x === 'object' && key in x ? null : said(at, 'not there'); }
function hasMore(x, names, at) {
  if (x === null || typeof x !== 'object') return null;
  const more = Reflect.ownKeys(x).filter((key) => !names.includes(key));
  return more.length ? said(at, 'with a further name: ' + String(more[0]).slice(0, ${LONG})) : null;
}
function others(list) {
  if (list === null || typeof list !== 'object') return null;
  return Object.fromEntries(Reflect.ownKeys(list).filter((key) => !/^(\\d+|length)$/.test(String(key))).map((key) => [key, 1]));
}
function isPlainObject(x, at) {
  const above = x !== null && typeof x === 'object' ? Object.getPrototypeOf(x) : null;
  return above === null || above === Object.prototype ? null : said(at, 'no plain object');
}`;
const TYPED = {
  ...{ i8: 'Int8Array', u8: 'Uint8Array', clamped: 'Uint8ClampedArray', i16: 'Int16Array', u16: 'Uint16Array' },
  ...{ i32: 'Int32Array', u32: 'Uint32Array', f32: 'Float32Array', f64: 'Float64Array' },
};
const isIndex = (key) => /^(0|[1-9]\d*)$/.test(key);

// Compares what the program gives with what is known. `checks` is JavaScript that gives the first difference as a text
// or null. `more` is JavaScript that gives a text when the program gives more or less than the recording can tell, and
// `gaps` are texts about what the recording does not hold. With one of these two nobody can say that it is the same.
// It is closed: every value ends in a rule that checks all of it, or in a gap.
class Comparison {
  checks = [];
  more = [];
  gaps = [];
  #known;
  #globals;
  #own; // Number of an object -> [[key, value, whether it was only read]]
  #met = new Map(); // Number of an object -> where it was compared
  constructor(known, globals) {
    this.#known = known;
    this.#globals = globals;
  }
  #entriesOf(id) {
    if (!this.#own) {
      this.#own = new Map();
      for (const [place, x] of this.#known.cells) {
        const dot = place?.indexOf('.') ?? -1;
        if (dot < 0) continue;
        const holder = place.slice(0, dot);
        const later = this.#known.since.get(Number(holder));
        if (later && !later.has(place)) continue;
        if (!this.#own.has(holder)) this.#own.set(holder, []);
        this.#own.get(holder).push([place.slice(dot + 1), x, this.#known.seen.has(place)]);
      }
    }
    return this.#own.get(String(id)) ?? [];
  }
  add(v, it) {
    const at = JSON.stringify(it);
    if (this.checks.length + this.more.length >= MOST) this.gap(`only the first ${MOST} values were compared`);
    else if (isPlain(v)) this.checks.push(`differs(${it}, ${literal(v)}, ${at})`);
    else if (!(v instanceof Ref)) this.gap('a value of a kind that is not recorded');
    else if (isStandard(this.#globals.get(v.id))) {
      this.checks.push(`${it} === ${this.#globals.get(v.id)} ? null : said(${at}, 'something else')`);
    } else if (v.what === 'text') this.#text(v, it, at);
    else if (/^(function|native|bound)$/.test(v.what)) {
      this.checks.push(`isOf('function', ${it}, ${at})`);
      this.gap('a function in it was not compared');
    } else if (v.what === 'Array' || v.what === 'typed' || (v.what === 'object' && !v.about)) this.#holder(v, it, at);
    else {
      this.checks.push(`${it} !== null && /^(object|function)$/.test(typeof ${it}) ? null : said(${at}, typeof ${it})`);
      this.gap(`an object of the kind ${v.about || v.what} in it was not compared`);
    }
  }
  #text(v, it, at) {
    this.checks.push(`isOf('string', ${it}, ${at})`);
    this.checks.push(`differs(${it}?.length, ${v.length}, ${JSON.stringify(`${it}.length`)})`);
    this.checks.push(`differs(String(${it}).slice(0, ${v.about.length}), ${literal(v.about)}, ${at})`);
    this.gap(`the same up to character ${v.about.length} of ${v.length}, the rest of the text is not recorded`);
  }
  #holder(v, it, at) {
    const before = this.#met.get(v.id);
    if (before) {
      // The same object again, perhaps inside of itself.
      this.more.push(`${it} === ${before} ? null : said(${at}, ${JSON.stringify(`not the object at ${before}`)})`);
      return;
    }
    this.#met.set(v.id, it);
    if (this.#known.changed.has(v.id))
      this.gap('a list or an object in it was changed by something that the recording does not tell');
    const isObject = v.what === 'object';
    const kind = v.what === 'typed' ? TYPED[v.about] : v.what;
    if (kind) this.checks.push(`isOf('${kind}', ${it}, ${at})`);
    else this.gap('numbers of a kind that is not recorded');
    const entries = this.#entriesOf(v.id);
    if (isObject) this.more.push(`isPlainObject(${it}, ${at})`);
    else this.#list(v, it, entries);
    const named = entries.filter(([key, x]) => isObject || (!isIndex(key) && key !== 'length' && !isMethod(v, key, x)));
    const own = named.filter(([key, x]) => !isMethod(v, key, x));
    if (isObject && !own.length) this.gap('nothing is recorded of what an object in it holds');
    for (const [key, x, isRead] of own) this.#entry(x, isRead, it, key);
    const names = own.map(([key]) => key);
    if (isObject) this.more.push(`hasMore(${it}, ${JSON.stringify(names)}, ${at})`);
    // The entries of a list are counted by its length.
    else this.more.push(`hasMore(others(${it}), ${JSON.stringify(names)}, ${at})`);
  }
  // One that was read and not found can be there without a value or not be there: the recording has one word for both.
  #entry(x, isRead, it, key) {
    const place = `${it}?.[${isIndex(key) ? key : JSON.stringify(key)}]`;
    if (!(isRead && x === undefined))
      this.checks.push(`lacks(${it}, ${JSON.stringify(key)}, ${JSON.stringify(place)})`);
    this.add(x, place);
  }
  #list(v, it, entries) {
    const told = entries.find(([key]) => key === 'length')?.[1];
    // What was said when the list was first seen, which may have been before the program filled it.
    const first = v.what === 'Array' ? Number(v.about) : NaN;
    const isGone = (key) => v.what === 'Array' && this.#known.gone.has(`${v.id}.${key}`);
    const listed = entries.filter(([key]) => isIndex(key) && !isGone(key)).sort(([a], [b]) => a - b);
    // A read behind the end of a list finds nothing, and is no entry.
    const end = typeof told === 'number' ? told : first || 0;
    const own = listed.filter(([key, x, isRead]) => !(isRead && x === undefined && !(Number(key) < end)));
    const known = own.length ? Number(own.at(-1)[0]) + 1 : 0;
    const length = Math.max(known, typeof told === 'number' ? told : 0);
    const isSure = typeof told === 'number' ? told >= known : first === known;
    const isLength = [`${it}?.length`, length, JSON.stringify(`${it}.length`)].join(', ');
    if (isSure) this.checks.push(`differs(${isLength})`);
    for (const [key, x, isRead] of own) this.#entry(x, isRead, it, key);
    let whole = 0; // Entries without a gap from the beginning
    while (whole < own.length && Number(own[whole][0]) === whole) whole++;
    const least = typeof told === 'number' ? length : Math.max(length, first || 0);
    if (whole < least) this.gap(`the same up to entry ${whole} of ${least}, not all of the others are recorded`);
    // A list only grows by what is written into it. Bytes have their length from the beginning.
    else if (v.what === 'typed' && !isSure) this.gap('how many bytes or numbers there are is not recorded');
    else if (!isSure) this.more.push(`differs(${isLength})`);
  }
  gap(text) {
    if (!this.gaps.includes(text)) this.gaps.push(text);
  }
}
// Methods such as push are there without being written down. A read of one says nothing about what a list holds.
const isMethod = (v, key, x) =>
  x instanceof Ref &&
  x.what === 'native' &&
  x.about === key &&
  typeof (v.what === 'object' ? {} : [])[key] === 'function';

// What the run wrote into the global object, or into the variables of the page: [[JavaScript for the place, value]].
function toOutside(lifted, run, cells, names) {
  const written = lifted.steps
    .filter((s) => s.run === run.index)
    .flatMap((s) => s.stretches.flatMap((x) => x.effects.filter((e) => e.target).map((e) => e.place)));
  return [...new Set(written)].flatMap((place) => {
    const [, holder, key] = /^([^.]*)\.(.*)$/s.exec(place) ?? [];
    const isGlobal = holder === 'global' || lifted.globals.get(Number(holder)) === 'globalThis';
    if (!isGlobal) return [];
    return [[`${names.get(Number(holder)) ?? 'globalThis'}[${JSON.stringify(key)}]`, cells.get(place)]];
  });
}

/**
 * Tells what the run gave: { checks, more, gaps, text, compared } with what Comparison finds of `result`, or null if
 * the script got nothing from it that could be compared. `names`: number of an object -> its name in that JavaScript.
 */
export function recorded(lifted, run, names) {
  const known = memoryAfter(lifted, run);
  const { cells } = known;
  const found = new Comparison(known, lifted.globals);
  const isTold = () => found.checks.length + found.gaps.length > 0;
  const outside = toOutside(lifted, run, cells, names);
  if (run.gave !== undefined) {
    found.add(run.gave, 'result');
    for (const [it, v] of outside) found.add(v, it);
    if (run.outputs.size) found.gap('what it left behind for the script was not compared');
    const text = isPlain(run.gave) ? short(literal(run.gave)) : 'a list or an object';
    return { ...found, text, compared: 'returned' };
  }
  // It gave nothing, but the script read something afterwards that it had left in its memory.
  const left = leftBy(run, cells);
  const one = left.length === 1;
  left.forEach((v, n) => found.add(v, one ? 'result' : `result?.[${n}]`));
  for (const [it, v] of outside) found.add(v, it);
  if (!isTold()) return null;
  const told = (v) => (isPlain(v) ? short(literal(v)) : 'an object');
  const text = one && isPlain(left[0]) ? short(literal(left[0])) : 'what it left';
  return { ...found, text: left.length ? text : short(outside.map(([, v]) => told(v)).join(', ')), compared: 'left' };
}

// Whether it failed because an object of the page is only a plain one here. The trace has no word for a Set or a Date,
// but it says that the script called a method of the browser on it.
function lacksMethod(said, lifted, run) {
  const [, name] = /([\w$]+) is not a function$/.exec(said) ?? [];
  if (!name || name in {} || name in []) return false;
  const isIt = ({ callee }) => callee instanceof Ref && callee.what === 'native' && callee.about === name;
  const inFormula = (f) =>
    Array.isArray(f) && ((f[0] === 'call' && f[1] === name) || f.some((part) => inFormula(part)));
  return lifted.steps
    .filter((s) => s.run === run.index)
    .some((s) => s.stretches.some((x) => x.calls.some(isIt) || x.effects.some((e) => inFormula(e.f))));
}

// Each round of a loop is at least one recorded step. With another value it may go round more often.
const MORE = 10;
const counted = (made, { steps }) => ({ ...made, code: withTurns(made.code, MORE * (steps.length + 1000)) });

// A result that the interpreter wrote without being seen looks as if it had been there from the beginning:
// `function vm(v = 3582672807) { return v; }`. Then another value there comes out unchanged, and the program shows
// nothing. One that did stand there from the beginning may be handed on.
async function dependsOnMore(made, lifted, run, runScript) {
  const isResult = ({ value }) => isPlain(value) && value !== undefined && Object.is(value, run.gave);
  if (!lifted.unseen?.has(run.gave) || !made.params.some(isResult)) return true;
  const other = typeof run.gave === 'number' ? run.gave + 1 : `${String(run.gave)}~`;
  const params = made.params.map((p) => (isResult(p) ? { ...p, value: other } : p));
  const { lines, call } = peeled({ ...counted(made, lifted), params }, lifted.globals);
  const again = `(() => { try { return Object.is(${call}, ${literal(other)}); } catch { return false; } })()`;
  return (await runScript(`${lines.join('\n')}\n${inOneLine(`String(${again})`)}`)) !== 'true';
}

// The first entry of a list that the program reads and the recording does not hold, such as those of a literal `[1, 2]`
// that the interpreter joined with something. Without them another result says nothing about the program.
async function missingEntry(made, lifted, runScript) {
  const { lines, call } = peeled(counted(made, lifted), lifted.globals, { isWatched: true });
  const asked = `(() => { try { ${call}; } catch {} return unseen ?? ''; })()`;
  return runScript(`${lines.join('\n')}\n${inOneLine(asked)}`);
}

/** JavaScript that gives a text as one line of plain letters, which is all that the test program can print. */
const inOneLine = (text) =>
  `JSON.stringify(${text}).replace(/[^ -~]/g, (c) => '\\\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))`;

const NO_ENTRY = 'it reads an entry of a list that is not in the recording';
const NO_NAMES = 'it asks which names an object has, and that is not in the recording';
const NOT_THERE = 'it needs something that is not in the recording';
const cutText = ({ length, known }) =>
  `it reads a text of ${length} characters: the recording holds the first ${known}, and the script does not show the rest`;
const NO_ROOM = 'it needed more memory than the V8 test program may take';
const stopped = (why, detail) => ({ verdict: 'stopped', why, detail });

/**
 * Runs a decompiled program in the V8 test program and compares. `runScript(source)` gives the text the script gave;
 * without it nothing is run. { verdict, why, detail, compared }: `same`, `other`, `stopped` (it came to code that
 * nobody saw, or to something not recorded), or `nothing` if the run left nothing that the script used. `detail` can
 * hold text of the page, `why` never does.
 */
export async function tryOnRecorded(made, lifted, run, runScript) {
  if (!runScript) return stopped('the program was not run here');
  const { lines, call, unknown, cutTexts, names, missing, collections } = peeled(counted(made, lifted), lifted.globals);
  const expected = recorded(lifted, run, names);
  const asks = lifted.steps.some((s) => s.run === run.index && s.stretches.some((x) => x.calls.length));
  if (!expected && !asks) return { verdict: 'nothing', why: 'nothing that it gives or leaves is used by the script' };
  if (cutTexts.length) return stopped(cutText(cutTexts[0]), unknown.slice(0, 3).join('; '));
  if (unknown.length) return stopped(NOT_THERE, unknown.slice(0, 3).join('; '));
  const source = `${lines.join('\n')}
${HELPERS}
${inOneLine(`(() => {
  try {
    const result = ${call};
    const wrong = [${(expected?.checks ?? []).join(',\n')}].find(Boolean);
    const more = wrong ? null : [${(expected?.more ?? []).join(',\n')}].find(Boolean);
    return wrong ? 'ran ' + wrong : more ? 'more ' + more : 'ran same';
  } catch (e) { return (e?.isStop ? 'stopped ' : 'threw ') + String(e?.message ?? e); }
})()`)}`;
  const how = {};
  const text = await runScript(source, how);
  if (text === null && how.why === 'memory') return stopped(NO_ROOM);
  if (text === null) return stopped('it did not come to an end in the V8 test program');
  if (/^(ran same$|more )/.test(text))
    return ranSame(text, expected, () => dependsOnMore(made, lifted, run, runScript));
  const said = short(text.replace(/^\w+ /, ''));
  if (text.startsWith('threw') && isNoRoom(said)) return stopped(NO_ROOM, said);
  const unseen = text.startsWith('stopped') ? null : await missingEntry(made, lifted, runScript);
  if (unseen) {
    const isOfNames = unseen.startsWith(NAMES_OF); // No program that decodes something asks for these
    return { ...stopped(isOfNames ? NO_NAMES : NO_ENTRY, `${unseen}, and then ${said}`), isMissing: !isOfNames };
  }
  if (said.startsWith(TURNS))
    return { verdict: 'other', why: 'with the recorded input it does not come to an end', detail: said };
  if (said.startsWith(NEEDS) || (missing.length && !text.startsWith('stopped'))) return stopped(NOT_THERE, said);
  if (text.startsWith('stopped')) return { ...stopped('it came to a way that nobody recorded', said), isAstray: true };
  const isFailed = text.startsWith('threw');
  const detail = isFailed ? said : `${said}, but the script got ${expected.text}`;
  return (
    outsideOf({ made, lifted, run, collections, isFailed, said, detail }) ?? {
      verdict: 'other',
      why: isFailed
        ? 'it could not run with the recorded input, and the script did'
        : 'run with the recorded input it gives another result',
      detail,
    }
  );
}

// It gave what was recorded, as far as that goes.
async function ranSame(text, expected, dependsOnIt) {
  const more = text.startsWith('more ') ? short(text.slice('more '.length)) : null;
  // One that gives nothing is run all the same: it may not throw where the script did not.
  if (!more && !expected) return stopped('it gives nothing back, so only its calls could tell whether it is right');
  if (!more && !(await dependsOnIt()))
    return stopped(
      'something wrote the result without being seen, so nothing shows that this program works it out',
      expected.text,
    );
  if (more || expected.gaps.length)
    return stopped(
      'it gives the same as far as the recording goes, which does not hold all of the result',
      more ? `the same up to the last entry that is recorded, but ${more}` : expected.gaps.slice(0, 3).join('; '),
    );
  const why = 'run with the recorded input it gives the recorded result';
  return { verdict: 'same', why, detail: expected.text, compared: expected.compared };
}

// It gave something else, or threw. Whether what is missing around it can be the reason, or null.
function outsideOf({ made, lifted, run, collections, isFailed, said, detail }) {
  if (isFailed && lacksMethod(said, lifted, run)) return stopped(NOT_THERE, detail);
  if (collections.length) return stopped(NOT_THERE, `what ${collections[0]} held before, and then ${detail}`);
  // A name that nothing defines is a fault of the program, unless a browser would have it.
  const [, name] = (isFailed && /^(\S+) is not defined$/.exec(said)) || [];
  const isOurs = name !== undefined && !OUTSIDE.test(name);
  return !isOurs && OUTSIDE.test(made.code) ? stopped('it asks for things that change', detail) : null;
}
