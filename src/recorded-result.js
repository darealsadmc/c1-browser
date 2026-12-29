// What a run of a VM left behind in the recording, and whether its decompiled program leaves the same when it runs with
// the recorded input. Formulas can fit every step of a loop that is no program at all, so this asks for the result.
import { NEEDS, peeled } from './peel.js';
import { Ref } from './shadow.js';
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

// Everything that is known of the memory when a run is over: Map place -> value.
function memoryAfter(lifted, run) {
  const cells = new Map();
  const inside = lifted.steps.filter((s) => s.at >= run.from && s.at <= run.until).sort((a, b) => a.at - b.at);
  for (const { stretches } of inside) {
    for (const s of stretches) {
      for (const [place, v] of s.reads) if (!cells.has(place)) cells.set(place, v);
      for (const e of s.effects) cells.set(e.place, e.v);
      for (const [place, v] of s.aside) cells.set(place, v);
    }
  }
  return cells;
}

// Compares what the program gives with what is known. `checks` is JavaScript that gives the first difference as a text
// or null. `more` is JavaScript that gives a text when the program gives more or less than the recording can tell, and
// `gaps` are texts about what the recording does not hold. With one of these two nobody can say that it is the same.
class Comparison {
  checks = [];
  more = [];
  gaps = [];
  #cells;
  #own; // Number of an object -> [[key, value]]
  #open = new Set(); // The objects around the one in hand
  constructor(cells) {
    this.#cells = cells;
  }
  #entriesOf(id) {
    if (!this.#own) {
      this.#own = new Map();
      for (const [place, x] of this.#cells) {
        const dot = place?.indexOf('.') ?? -1;
        if (dot < 0) continue;
        const holder = place.slice(0, dot);
        if (!this.#own.has(holder)) this.#own.set(holder, []);
        this.#own.get(holder).push([place.slice(dot + 1), x]);
      }
    }
    return this.#own.get(String(id)) ?? [];
  }
  add(v, it) {
    const at = JSON.stringify(it);
    if (this.checks.length >= MOST) this.#gap(`only the first ${MOST} values were compared`);
    else if (isPlain(v)) this.checks.push(`differs(${it}, ${literal(v)}, ${at})`);
    else if (v instanceof Ref && v.what === 'text') {
      this.checks.push(`differs(${it}?.length, ${v.length}, ${JSON.stringify(`${it}.length`)})`);
      this.checks.push(`differs(String(${it}).slice(0, ${v.about.length}), ${literal(v.about)}, ${at})`);
      this.#gap(`the same up to character ${v.about.length} of ${v.length}, the rest of the text is not recorded`);
    } else if (v instanceof Ref && (v.what === 'Array' || v.what === 'object') && !this.#open.has(v.id)) {
      this.#open.add(v.id);
      if (v.what === 'Array') this.#list(v, it);
      else for (const [key, x] of this.#entriesOf(v.id)) this.add(x, `${it}?.[${JSON.stringify(key)}]`);
      this.#open.delete(v.id);
    }
  }
  #list(v, it) {
    const entries = this.#entriesOf(v.id);
    const own = entries.filter(([key]) => /^\d+$/.test(key)).sort(([a], [b]) => a - b);
    const known = own.length ? Number(own.at(-1)[0]) + 1 : 0;
    const told = entries.find(([key]) => key === 'length')?.[1];
    // What was said when the list was first seen, which may have been before the program filled it.
    const first = Number(v.about);
    const length = Math.max(known, typeof told === 'number' ? told : 0);
    const isSure = typeof told === 'number' ? told >= known : first === known;
    const isLength = [`${it}?.length`, length, JSON.stringify(`${it}.length`)].join(', ');
    if (isSure) this.checks.push(`differs(${isLength})`);
    for (const [key, x] of own) this.add(x, `${it}?.[${key}]`);
    let whole = 0; // Entries without a gap from the beginning
    while (whole < own.length && Number(own[whole][0]) === whole) whole++;
    const least = Math.max(length, first || 0);
    if (own.length && whole < least)
      this.#gap(`the same up to entry ${whole} of ${least}, not all of the others are recorded`);
    else if (!isSure && own.length) this.more.push(`differs(${isLength})`);
  }
  #gap(text) {
    if (!this.gaps.includes(text)) this.gaps.push(text);
  }
}

// What the run wrote into the global object, or into the variables of the page: [[JavaScript for the place, value]].
function toOutside(lifted, run, cells, names) {
  const written = lifted.steps
    .filter((s) => s.run === run.index)
    .flatMap((s) => s.stretches.flatMap((x) => x.effects.filter((e) => e.target).map((e) => e.place)));
  return [...new Set(written)].flatMap((place) => {
    const [, holder, key] = /^([^.]*)\.(.*)$/s.exec(place) ?? [];
    const isGlobal = holder === 'global' || lifted.globals.get(Number(holder)) === 'globalThis';
    if (!isGlobal || !isPlain(cells.get(place))) return [];
    return [[`${names.get(Number(holder)) ?? 'globalThis'}[${JSON.stringify(key)}]`, cells.get(place)]];
  });
}

/**
 * Tells what the run gave: { checks, more, gaps, text, compared } with what Comparison finds of `result`, or null if
 * the script got nothing from it that could be compared. `names`: number of an object -> its name in that JavaScript.
 */
function recorded(lifted, run, names) {
  const cells = memoryAfter(lifted, run);
  const found = new Comparison(cells);
  if (run.gave !== undefined && typeof run.gave !== 'symbol') {
    found.add(run.gave, 'result');
    return found.checks.length
      ? { ...found, text: isPlain(run.gave) ? short(literal(run.gave)) : 'a list or an object', compared: 'returned' }
      : null;
  }
  // It gave nothing, but the script read something afterwards that it had left in its memory.
  const left = [...run.outputs.keys()].map((place) => cells.get(place));
  const one = left.length === 1;
  left.forEach((v, n) => found.add(v, one ? 'result' : `result?.[${n}]`));
  if (found.checks.length)
    return { ...found, text: one && isPlain(left[0]) ? short(literal(left[0])) : 'what it left', compared: 'left' };
  const outside = toOutside(lifted, run, cells, names);
  if (!outside.length) return null;
  const text = outside.map(([, v]) => short(literal(v))).join(', ');
  for (const [it, v] of outside) found.add(v, it);
  return { ...found, text: short(text), compared: 'left' };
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

/**
 * Runs a decompiled program in the V8 test program and compares. `runScript(source)` gives the text the script gave;
 * without it nothing is run. { verdict, why, detail, compared }: `same`, `other`, `stopped` (it came to code that
 * nobody saw, or to something not recorded), or `nothing` if the run left nothing that the script used. `detail` can
 * hold text of the page, `why` never does.
 */
export async function tryOnRecorded(made, lifted, run, runScript) {
  if (!runScript) return { verdict: 'stopped', why: 'the program was not run here' };
  const { lines, call, unknown, names, missing, collections } = peeled(counted(made, lifted), lifted.globals);
  const expected = recorded(lifted, run, names);
  const asks = lifted.steps.some((s) => s.run === run.index && s.stretches.some((x) => x.calls.length));
  if (!expected && !asks) return { verdict: 'nothing', why: 'nothing that it gives or leaves is used by the script' };
  if (unknown.length)
    return {
      verdict: 'stopped',
      why: 'it needs something that is not in the recording',
      detail: unknown.slice(0, 3).join('; '),
    };
  const source = `${lines.join('\n')}
function differs(is, was, at) {
  return Object.is(is, was) ? null : at.replace('result', 'it') + ' is ' + String(is).slice(0, ${LONG});
}
${inOneLine(`(() => {
  try {
    const result = ${call};
    const wrong = [${(expected?.checks ?? []).join(',\n')}].find(Boolean);
    const more = wrong ? null : [${(expected?.more ?? []).join(',\n')}].find(Boolean);
    return wrong ? 'ran ' + wrong : more ? 'more ' + more : 'ran same';
  } catch (e) { return (e?.isStop ? 'stopped ' : 'threw ') + String(e?.message ?? e); }
})()`)}`;
  const text = await runScript(source);
  if (text === null) return { verdict: 'stopped', why: 'it did not come to an end in the V8 test program' };
  // One that gives nothing is run all the same: it may not throw where the script did not.
  if (text === 'ran same' && !expected)
    return { verdict: 'stopped', why: 'it gives nothing back, so only its calls could tell whether it is right' };
  if (text === 'ran same' && !(await dependsOnMore(made, lifted, run, runScript)))
    return {
      verdict: 'stopped',
      why: 'something wrote the result without being seen, so nothing shows that this program works it out',
      detail: expected.text,
    };
  const more = text.startsWith('more ') ? short(text.slice('more '.length)) : null;
  if (more || (text === 'ran same' && expected.gaps.length))
    return {
      verdict: 'stopped',
      why: 'it gives the same as far as the recording goes, which does not hold all of the result',
      detail: more
        ? `the same up to the last entry that is recorded, but ${more}`
        : expected.gaps.slice(0, 3).join('; '),
    };
  if (text === 'ran same')
    return {
      verdict: 'same',
      why: 'run with the recorded input it gives the recorded result',
      detail: expected.text,
      compared: expected.compared,
    };
  const said = short(text.replace(/^\w+ /, ''));
  const unseen = text.startsWith('stopped') ? null : await missingEntry(made, lifted, runScript);
  if (unseen)
    return {
      verdict: 'stopped',
      why: 'it reads an entry of a list that is not in the recording',
      detail: `${unseen}, and then ${said}`,
      isMissing: true,
    };
  if (said.startsWith(TURNS))
    return { verdict: 'other', why: 'with the recorded input it does not come to an end', detail: said };
  if (said.startsWith(NEEDS) || (missing.length && !text.startsWith('stopped')))
    return { verdict: 'stopped', why: 'it needs something that is not in the recording', detail: said };
  if (text.startsWith('stopped'))
    return { verdict: 'stopped', why: 'it came to a way that nobody recorded', detail: said };
  const isFailed = text.startsWith('threw');
  const detail = isFailed ? said : `${said}, but the script got ${expected.text}`;
  if (isFailed && lacksMethod(said, lifted, run))
    return { verdict: 'stopped', why: 'it needs something that is not in the recording', detail };
  if (collections.length)
    return {
      verdict: 'stopped',
      why: 'it needs something that is not in the recording',
      detail: `what ${collections[0]} held before, and then ${detail}`,
    };
  // A name that nothing defines is a fault of the program, unless a browser would have it.
  const [, name] = (isFailed && /^(\S+) is not defined$/.exec(said)) || [];
  const isOurs = name !== undefined && !OUTSIDE.test(name);
  if (!isOurs && OUTSIDE.test(made.code)) return { verdict: 'stopped', why: 'it asks for things that change', detail };
  return {
    verdict: 'other',
    why: isFailed
      ? 'it could not run with the recorded input, and the script did'
      : 'run with the recorded input it gives another result',
    detail,
  };
}
