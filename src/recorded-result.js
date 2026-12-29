// What a run of a VM left behind in the recording, and whether its decompiled program leaves the same when it runs with
// the recorded input. Formulas can fit every step of a loop that is no program at all, so this asks for the result.
import { peeled } from './peel.js';
import { Ref } from './shadow.js';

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

/**
 * Tells what the run gave: { checks, text } with JavaScript that compares `result` with it, or null if the script got
 * nothing from it that could be compared.
 */
function recorded(lifted, run) {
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
  return checks.length ? { checks, text: one && isPlain(left[0]) ? short(literal(left[0])) : 'what it left' } : null;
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
  const expected = recorded(lifted, run);
  if (!expected) {
    const asks = lifted.steps.some((s) => s.run === run.index && s.stretches.some((x) => x.calls.length));
    return asks
      ? { verdict: 'stopped', why: 'it gives nothing back, so only its calls could tell whether it is right' }
      : { verdict: 'nothing', why: 'nothing that it gives or leaves is used by the script' };
  }
  const { lines, call, unknown } = peeled(made, lifted.globals);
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
    return 'ran ' + ([${expected.checks.join(',\n')}].find(Boolean) ?? 'same');
  } catch (e) { return (e?.isStop ? 'stopped ' : 'threw ') + String(e?.message ?? e); }
})()`)}`;
  const text = await runScript(source);
  if (text === null) return { verdict: 'stopped', why: 'it did not come to an end in the V8 test program' };
  if (text === 'ran same')
    return { verdict: 'same', why: 'run with the recorded input it gives the recorded result', detail: expected.text };
  const said = short(text.replace(/^\w+ /, ''));
  if (text.startsWith('stopped'))
    return { verdict: 'stopped', why: 'it came to a way that nobody recorded', detail: said };
  const detail = `${said}, but the script got ${expected.text}`;
  if (OUTSIDE.test(made.code)) return { verdict: 'stopped', why: 'it asks for things that change', detail };
  const does = text.startsWith('threw') ? 'fails' : 'gives another result';
  return { verdict: 'other', why: `run with the recorded input it ${does}`, detail };
}
