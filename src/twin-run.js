// Runs two scripts that should do the same, each in a locked process of its own (src/twin-room.js is its inside), and
// compares line by line what they ask the browser, give it, leave in their globals and throw. Both get the same
// answers.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { canLock } from './locked-run.js';
import { printedAnew } from './own-script.js';
import { withMarks } from './reached.js';
import { parse, scopesOf } from './scopes.js';
import { BROWSER, isAlwaysThere, isStandard } from './standard.js';

const ROOM = fileURLToPath(new URL('twin-room.js', import.meta.url));
const MEGABYTES = 512;
const LARGEST = 64 << 20; // Characters of an answer
const START = 10_000; // Milliseconds until the process must be there and gone, beside those of the script
const MORE =
  'console alert confirm prompt clearTimeout clearInterval cancelAnimationFrame removeEventListener dispatchEvent Event CustomEvent Node Element HTMLElement HTMLCanvasElement DOMParser getSelection open close focus blur print scroll scrollTo innerWidth innerHeight outerWidth outerHeight devicePixelRatio requestIdleCallback'.split(
    ' ',
  );

/** Names of a script: { own: that it declares or makes at its top, free: that it only uses }. */
export function namesIn(code) {
  const { variables, of, assigned, program } = scopesOf(parse(code));
  const own = variables.filter((v) => v.scope === program).map((v) => v.name);
  const free = new Set();
  for (const [id, v] of of) if (!v && !assigned.has(id.name)) free.add(id.name);
  return { own: [...new Set([...own, ...assigned])], free: [...free] };
}

/** What one script did: { lines: [[kind, text]], isFull, isStopped, missing, functions, … } or { broken: words }. */
export function watched(code, { names, calls = [], seconds = 10, marks }) {
  const declared = namesIn(code).own;
  const limit = seconds * 1000;
  const job = JSON.stringify({ code, names, declared, calls, browser: [...BROWSER, ...MORE], limit, marks });
  // The script may use eval, but only its own: nothing of Node outside of its context can make code of a text.
  const rights = ['--permission', `--allow-fs-read=${ROOM}`, '--disallow-code-generation-from-strings'];
  const child = spawn(process.execPath, [...rights, `--max-old-space-size=${MEGABYTES}`, '--no-warnings', ROOM], {
    cwd: os.tmpdir(),
    env: { TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const { promise, resolve } = Promise.withResolvers();
  let said = '';
  let broken = 'its process ended by itself, perhaps for lack of memory';
  const stop = (why) => {
    broken = why;
    child.kill();
  };
  const timer = setTimeout(() => stop(`it did not end within ${seconds} seconds`), seconds * 1000 + START);
  child.stdout.setEncoding('utf8').on('data', (text) => {
    said += text;
    if (said.length > LARGEST) stop('what it did is too long');
  });
  child.stdin.on('error', () => {}); // It ended before it had read everything.
  child.stdin.end(job);
  child.on('error', (e) => stop(e.message));
  child.on('close', () => {
    clearTimeout(timer);
    resolve(said.endsWith('\n') ? JSON.parse(said) : { broken });
  });
  return promise;
}

const isCut = (x) => x.isStopped || x.isFull;
const isAlike = (a, b) => a[0] === b[0] && a[1] === b[1];

// How many functions of a script begin in the run that gave `lines`: { ran, all }. It takes another run, with marks in
// the functions. Undefined when that does something else, as a script does that looks at its own text.
async function reachOf(code, how, plain) {
  const { code: marked, ...marks } = withMarks(code);
  if (!marks.all) return { ran: 0, all: 0 };
  const run = await watched(marked, { ...how, marks });
  if (run.broken) return undefined;
  const isOver = !isCut(run) && !isCut(plain);
  if (isOver && run.lines.length !== plain.lines.length) return undefined;
  const both = Math.min(run.lines.length, plain.lines.length);
  if (!run.lines.slice(0, both).every((line, n) => isAlike(line, plain.lines[n]))) return undefined;
  return { ran: run.reached, all: marks.all };
}

// The numbers of the lines that are others in the second run, and all of them when it has more or fewer.
function apart(a, b) {
  const found = new Set();
  if (a.lines.length !== b.lines.length) return null;
  a.lines.forEach((line, n) => isAlike(line, b.lines[n]) || found.add(n));
  return found;
}

const AROUND = 3; // Lines before the first difference
/**
 * Compares two scripts. `calls` are expressions that both work out afterwards, `isAlone` says that their globals may be
 * others. Gives { state: 'same' | 'same so far' | 'different' | 'undecided', why?, gaps, counts: Map kind -> lines,
 * missing, first?, original, readable, reach? }, where `first` is { before, original, readable }. `gaps` says what was
 * not compared as [what, how often], and with one of them it is only `same so far`. With `isCounted`, and when nothing
 * differs, `reach` is { ran, all }: how many functions of the original began. Where something differs, a third run has
 * the original only printed anew: lines that differ there too are left out, and `byText` counts them.
 */
export async function twins(original, readable, { calls = [], seconds = 10, isAlone = false, isCounted = false } = {}) {
  if (!canLock())
    throw new Error('Two scripts can only be run with Node 25 or newer, which can keep them off the network');
  const names = namesIn(original);
  if (isAlone) names.own = [];
  const how = { names, calls, seconds };
  const [a, b] = await Promise.all([original, readable].map((code) => watched(code, how)));
  const broken = a.broken ?? b.broken;
  if (broken) return { state: 'undecided', why: `${a.broken ? 'the original' : 'the readable script'}: ${broken}` };
  const shorter = Math.min(a.lines.length, b.lines.length);
  let same = 0;
  while (same < shorter && isAlike(a.lines[same], b.lines[same])) same++;
  const counts = new Map();
  for (const [kind] of a.lines.slice(0, same)) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const about = { counts, same, missing: a.missing.filter((name) => !isStandard(name) && !isAlwaysThere(name)) };
  const told = { ...about, original: a, readable: b };
  const ends = [a, b].map((x) => x.lines.length === same);
  // A script whose lines are over because its time was over says nothing about the next line of the other.
  const isOpen = (ends[0] && isCut(a)) || (ends[1] && isCut(b));
  const isSame = ends[0] && ends[1] && !isCut(a) && !isCut(b);
  if (isCounted && (isSame || isOpen)) told.reach = await reachOf(original, how, a);
  // Only a plain `same` when nothing was left out: `gaps` names all that was, as [what, how often].
  told.gaps = [...a.gaps];
  if (a.waiting) told.gaps.push(['a function that the browser was given', a.waiting]);
  if (a.lines.some(([kind]) => kind === 'end')) told.gaps.push(['what comes after the error that ended it', 1]);
  if (isSame) return { ...told, state: told.gaps.length ? 'same so far' : 'same' };
  if (isOpen) {
    const who = isCut(a) && isCut(b) ? 'both scripts were' : isCut(a) ? 'the original was' : 'the readable script was';
    const why = `${who} stopped after ${seconds} seconds or 50,000 lines, and until then nothing differs`;
    return { ...told, state: 'undecided', why };
  }
  // A script that looks at its own text or at places in it differs from every other form of itself.
  const [theirs, anew] = [apart(a, b), await watched(await printedAnew(original), how)];
  const byText = anew.broken ? null : apart(a, anew);
  const own = theirs && byText ? [...theirs].find((n) => !byText.has(n)) : same;
  if (own === undefined) {
    const why = `All ${theirs.size} lines that differ also differ when the original is only printed anew, so it looks at its own text or places in it, and they say nothing about the other script`;
    if (isCounted) told.reach = await reachOf(original, how, a);
    return { ...told, state: 'undecided', why };
  }
  const line = (x) => x.lines[own]?.[1] ?? null;
  const before = a.lines.slice(Math.max(0, own - AROUND), own).map(([, text]) => text);
  const first = { before, original: line(a), readable: line(b), at: own };
  return { ...told, state: 'different', first, ...(byText?.size && { byText: byText.size }) };
}
