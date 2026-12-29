// What a run of a VM left behind in the recording, and whether its decompiled program leaves the same when it runs with
// the recorded input. Formulas can fit every step of a loop that is no program at all, so this asks for the result.
import { NEEDS, peeled } from './peel.js';
import { Ref } from './shadow.js';
import { TURNS, withTurns } from './turns.js';

const DEEP = 3; // Lists inside lists that are compared
const MOST = 2000; // Entries of one list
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

// JavaScript that looks at `it` and gives the first difference as a text, or null. Only what is known is compared.
function comparison(v, cells, it, depth = 0) {
  if (isPlain(v)) return [`differs(${it}, ${literal(v)}, ${JSON.stringify(it)})`];
  if (!(v instanceof Ref) || (v.what !== 'Array' && v.what !== 'object') || depth >= DEEP) return [];
  const own = [...cells].filter(([place]) => place?.startsWith(`${v.id}.`)).slice(0, MOST);
  const parts = own.map(([place, x]) => [place.slice(`${v.id}.`.length), x]);
  return parts.flatMap(([key, x]) => comparison(x, cells, `${it}?.[${JSON.stringify(key)}]`, depth + 1));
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
 * Tells what the run gave: { checks, text } with JavaScript that compares `result` with it, or null if the script got
 * nothing from it that could be compared. `names`: number of an object -> its name in that JavaScript.
 */
function recorded(lifted, run, names) {
  const cells = memoryAfter(lifted, run);
  if (run.gave !== undefined && typeof run.gave !== 'symbol') {
    const checks = comparison(run.gave, cells, 'result');
    return checks.length
      ? { checks, text: isPlain(run.gave) ? short(literal(run.gave)) : 'a list or an object' }
      : null;
  }
  // It gave nothing, but the script read something afterwards that it had left in its memory.
  const left = [...run.outputs.keys()].map((place) => cells.get(place));
  const one = left.length === 1;
  const checks = left.flatMap((v, n) => comparison(v, cells, one ? 'result' : `result?.[${n}]`));
  if (checks.length) return { checks, text: one && isPlain(left[0]) ? short(literal(left[0])) : 'what it left' };
  const outside = toOutside(lifted, run, cells, names);
  if (!outside.length) return null;
  const text = outside.map(([, v]) => short(literal(v))).join(', ');
  return { checks: outside.flatMap(([it, v]) => comparison(v, cells, it)), text: short(text) };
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
 * without it nothing is run.
 * { verdict, why, detail }: `same`, `other`, `stopped` (it came to code that nobody saw, or to something not recorded),
 * or `nothing` if the run left nothing that the script used. `detail` can hold text of the page, `why` never does.
 */
export async function tryOnRecorded(made, lifted, run, runScript) {
  if (!runScript) return { verdict: 'stopped', why: 'the program was not run here' };
  const { lines, call, unknown, names, missing } = peeled(counted(made, lifted), lifted.globals);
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
    return 'ran ' + ([${(expected?.checks ?? []).join(',\n')}].find(Boolean) ?? 'same');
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
  if (text === 'ran same')
    return { verdict: 'same', why: 'run with the recorded input it gives the recorded result', detail: expected.text };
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
