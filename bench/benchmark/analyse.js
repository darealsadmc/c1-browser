// Runs the analysis on one case and scores what comes out. It uses the analysis the way `c1 vm SCRIPT --against OTHER`
// does, with nothing told to it. Everything that is counted here is compared with the known answers of the case.
//
//   node bench/benchmark/analyse.js CASE      prints one line of JSON
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { isDeepStrictEqual } from 'node:util';
import { Ref } from '../../src/shadow.js';
import { KINDS } from '../../src/source-slice.js';
import { traceOf } from '../../src/step-traces.js';
import { vmOpener } from '../../src/vm-recording.js';
import { caseNamed, QUICK, UNSOLVED } from './cases.js';
import { watchMemory } from './child.js';
import { judge, statesFor } from './compare.js';
import { saysOf, valuesOf } from './says.js';
import { walk } from './truth.js';

const PATIENCE = 3000; // Milliseconds for one run of a decompiled program
const MOST_TRIES = 5; // For a run that was stopped by the clock while the computer did something else
const EXAMPLES = 3;
export const MOST_SECONDS = 60; // Of computing, for one case
const MOST_HELD = 1500; // Megabytes with what is outside of V8's heap
const RECORDINGS = [1, 2, 5];
const NAMES = ['right', 'partly', 'wrong', 'unknown', 'not compared'];

// Whether the steps that the analysis cut out are instructions of the program: [good, all] steps, and the addresses.
function compareSteps(layer, lifted) {
  const good = lifted.steps.filter(({ pc, opcode }) => layer.instructions.get(pc)?.number === opcode);
  const addresses = new Set(good.map(({ pc }) => pc));
  const isElsewhere = ({ pc, opcode }) => layer.instructions.get(pc)?.number !== opcode;
  const elsewhere = new Set(lifted.steps.filter(isElsewhere).map(({ pc }) => pc));
  return { good: good.length, all: lifted.steps.length, addresses, elsewhere };
}

function dispatcherVerdict({ good, all, addresses }, ran) {
  const share = all ? good / all : 0;
  const seen = [...ran].filter((at) => addresses.has(at)).length / ran.size;
  if (share > 0.95 && seen > 0.95) return 'right';
  return share > 0.5 && seen > 0.3 ? 'partly' : 'wrong';
}

export function scoreLayer(layer, inputs, lifted, { listing, initial }) {
  const walks = inputs.map((args) => walk(layer, args));
  const states = new Map();
  for (const run of walks) {
    for (const [at, some] of run.states) states.set(at, [...(states.get(at) ?? []), ...some]);
  }
  const steps = compareSteps(layer, lifted);
  const lists = listsOf(initial, lifted.globals);
  const rows = Map.groupBy(listing, ({ pc }) => pc);
  const formulas = Object.fromEntries(NAMES.map((name) => [name, 0]));
  const wrong = [];
  let missed = 0; // Not known, although one of the inputs runs it
  for (const [at, { name, number }] of layer.instructions) {
    // An instruction that no input reaches is tried on the registers that another one had.
    const from = states.get(at) ?? [...states.values()][at % states.size];
    const mine = rows.get(at)?.filter((row) => row.opcode === number || Number.parseFloat(row.opcode) === number);
    const { verdict, example } = judge(layer, at, mine, statesFor(from, at), lists);
    formulas[verdict]++;
    if (verdict === 'unknown' && states.has(at)) missed++;
    if (verdict === 'wrong') wrong.push({ at, name, ways: example.row });
  }
  return {
    dispatcher: dispatcherVerdict(steps, new Set(walks[0].states.keys())),
    instructions: layer.instructions.size,
    found: [...layer.instructions.keys()].filter((at) => rows.has(at) || steps.addresses.has(at)).length,
    elsewhere: steps.elsewhere.size,
    ran: [...layer.instructions.keys()].filter((at) => states.has(at)).length,
    missed,
    formulas,
    examples: wrong.slice(0, EXAMPLES),
  };
}

// ---- The decompiled program

const NOT_HELD = Symbol('not in the recording');

const stop = (why) => {
  throw Object.assign(new Error(why), { isStop: true });
};
// Something of the platform by its name. The script's own global names are not here.
function platform(name) {
  try {
    return vm.runInThisContext(name);
  } catch {
    return NOT_HELD;
  }
}

/**
 * What a parameter was in the recording, built again from what the analysis knows about it. `built`: number of an
 * object -> what stands for it, so that one list in two places stays one.
 */
function valueOf(v, { cells }, globals, built = new Map()) {
  if (typeof v === 'symbol') return NOT_HELD;
  if (!(v instanceof Ref)) return v;
  const known = globals.has(v.id) ? platform(globals.get(v.id)) : NOT_HELD;
  if (known !== NOT_HELD) return known;
  if (v.what === 'text') return v.about;
  if (built.has(v.id)) return built.get(v.id);
  if (v.what === 'typed' && KINDS[v.about]) {
    const own = [...cells].filter(([place]) => place.startsWith?.(`${v.id}.`));
    const entries = own.map(([place, held]) => [Number(place.slice(`${v.id}.`.length)), held]);
    const known = entries.filter(([key]) => Number.isInteger(key));
    const list = new KINDS[v.about](cells.get(`${v.id}.length`) ?? known.reduce((n, [key]) => Math.max(n, key + 1), 0));
    for (const [key, held] of known) list[key] = held;
    built.set(v.id, list);
    return list;
  }
  if (v.collection) {
    built.set(v.id, new globalThis[v.collection]());
    return built.get(v.id);
  }
  // Most programs only hold a function of the interpreter or compare it, so it matters only once it is called.
  if (v.what === 'function') built.set(v.id, () => stop(`the function ${v.about} is not in the recording`));
  if (v.what === 'function') return built.get(v.id);
  if (v.what !== 'Array' && v.what !== 'object') return NOT_HELD;
  const made = v.what === 'Array' ? [] : {};
  built.set(v.id, made);
  if (v.what === 'Array') made.length = Number(v.about) || 0;
  for (const [place, held] of cells) {
    if (!place.startsWith?.(`${v.id}.`)) continue;
    const key = place.slice(`${v.id}.`.length);
    if (key === 'length') continue;
    // A read behind the end found nothing. As an entry it would make the list longer than the script's.
    if (held === undefined && v.what === 'Array' && Number(key) >= made.length) continue;
    made[key] = valueOf(held, { cells }, globals, built);
  }
  return made;
}

// Lists that the interpreter keeps in variables of its own, such as its constants, by the name the listing gives them.
function listsOf(initial, globals) {
  const lists = {};
  for (const [name, v] of initial.variables) {
    if (!(v instanceof Ref) || v.what !== 'Array') continue;
    const list = valueOf(v, initial, globals);
    if (Array.isArray(list)) lists[name.replace('.', '_')] = list;
  }
  return lists;
}

// Arguments are found again by what they held. A recording only has the entries that were read, so what is missing in
// `part` says nothing, but what is there has to be the same.
function isLike(part, whole) {
  if (typeof part !== 'object' || part === null) return isDeepStrictEqual(part, whole);
  if (typeof whole !== 'object' || whole === null || Array.isArray(part) !== Array.isArray(whole)) return false;
  if (Array.isArray(part) && part.length !== whole.length) return false;
  return Object.keys(part).every((key) => part[key] === NOT_HELD || isLike(part[key], whole[key]));
}

const LONG = 8; // Letters of a text that nothing else holds by chance
/** Puts the arguments of another input where those of the recording were. `made`: list -> what stands for it. */
export function instead(value, seen, args, made = new Map()) {
  const same = seen.findIndex((arg) => isDeepStrictEqual(value, arg));
  const at = same >= 0 ? same : seen.findIndex((arg) => typeof arg === 'object' && isLike(value, arg));
  if (at >= 0) return args[at];
  if (typeof value !== 'object' || value === null || value === NOT_HELD) return value;
  if (made.has(value)) return made.get(value);
  if (!Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Object.prototype) return value;
    // An object of the interpreter with the input in it, as `machine.input`. A short text can be there by chance.
    const own = Object.assign({}, value);
    made.set(value, own);
    for (const [key, one] of Object.entries(value))
      if (typeof one === 'object' || (typeof one === 'string' && one.length >= LONG))
        own[key] = instead(one, seen, args, made);
    return own;
  }
  // The list that the registers of an outer VM begin with: the arguments, and more behind them.
  // One that is written before it is read is not in the recording, and what stands there makes no difference.
  const isHeld = (_, n) => n in value && value[n] !== NOT_HELD;
  const isSame = (arg, n) => !isHeld(arg, n) || isLike(value[n], arg);
  if (value.length >= seen.length && seen.some(isHeld) && seen.every(isSame)) {
    return [...args, ...value.slice(seen.length)];
  }
  const list = value.slice(); // With its holes
  made.set(value, list);
  value.forEach((one, n) => {
    if (typeof one === 'object' && one !== null) list[n] = instead(one, seen, args, made);
  });
  return list;
}

const holds = (value, what, depth = 0) =>
  value === what || (Array.isArray(value) && depth < 6 && value.some((one) => holds(one, what, depth + 1)));

// null for code that is only a description. Nobody can take that for an answer, so it is no wrong one.
function compile(code) {
  try {
    return new vm.Script(code);
  } catch {
    return null;
  }
}

// How a program is run, and how long it has computed. A test gives its own, so that the computer has no say in it.
const MACHINE = {
  run: (script) => script.runInThisContext({ timeout: PATIENCE }),
  // Milliseconds of computing so far, which other work on the computer does not change.
  computed() {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1000;
  },
};

export function tryProgram(made, globals, test, args, { machine = MACHINE, tries = MOST_TRIES } = {}) {
  const { seen, given, world, outcome, answer } = test;
  const before = machine.computed();
  try {
    Object.assign(globalThis, world?.(given(structuredClone(args))));
    const [built, others] = [new Map(), new Map()];
    const recorded = made.params.map(({ value }) => valueOf(value, made.initial, globals, built));
    const mine = recorded.map((value) => instead(value, given(seen), given(structuredClone(args)), others));
    if (mine.some((value) => holds(value, NOT_HELD)))
      return { verdict: 'unknown', why: 'a parameter is not in the recording' };
    globalThis.$run = { stop, mine };
    const code = `((stopped, unexplained) => (${made.code})(...$run.mine))($run.stop, $run.stop)`;
    const compiled = compile(code);
    if (!compiled) return { verdict: 'unknown', why: 'the code is no valid JavaScript' };
    const returned = machine.run(compiled);
    const said = outcome ? outcome() : returned;
    const right = answer(args);
    return isDeepStrictEqual(said, right)
      ? { verdict: 'right' }
      : { verdict: 'wrong', said: String(said), right: String(right) };
  } catch (error) {
    const hadItsTime = machine.computed() - before >= PATIENCE / 2;
    if (error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' && !hadItsTime && tries > 1)
      return tryProgram(made, globals, test, args, { machine, tries: tries - 1 });
    // A fault, but one that everybody sees: no answer came out.
    return error.isStop ? { verdict: 'unknown', why: error.message } : { verdict: 'broken', said: String(error) };
  }
}

export function scoreProgram(made, globals, test, inputs) {
  const runs = inputs.map((args) => tryProgram(made, globals, test, args));
  const count = (verdict) => runs.filter((run) => run.verdict === verdict).length;
  const examples = runs.filter(({ verdict }) => verdict !== 'right').slice(0, EXAMPLES);
  return {
    right: count('right'),
    wrong: count('wrong'),
    broken: count('broken'),
    unknown: count('unknown'),
    examples,
  };
}

// How many inputs nobody recorded stay on ways that recordings took, told by the known answers and not by whether the
// decompiled program stopped. The analysis takes its ways from one recording. The share for more of them is what it
// could reach by putting them together, no result of it.
export function scoreFresh(made, globals, test, layer) {
  const { fresh, recordings, given } = test;
  const waysOf = (args) => walk(layer, given(args)).ways;
  const taken = recordings.map(waysOf);
  const inputs = fresh.map((args) => ({ args, ways: waysOf(args) }));
  const staysOn = (count) => {
    const known = new Set(taken.slice(0, count).flatMap((ways) => [...ways]));
    return inputs.filter(({ ways }) => ways.isSubsetOf(known));
  };
  const one = new Set(staysOn(1));
  const score = (some) =>
    made
      ? scoreProgram(made, globals, test, some.map(({ args }) => args)) // prettier-ignore
      : { right: 0, wrong: 0, broken: 0, unknown: some.length, examples: [] };
  return {
    inputs: inputs.length,
    stay: Object.fromEntries(RECORDINGS.map((count) => [count, staysOn(count).length])),
    on: score([...one]),
    off: score(inputs.filter((input) => !one.has(input))),
  };
}

/** The score of a layer that the analysis did not reach: nothing is known, and nothing is left out of the count. */
export function nothing(layer, inputs) {
  const ran = new Set(inputs.flatMap((args) => [...walk(layer, args).states.keys()])).size;
  return {
    dispatcher: 'none',
    instructions: layer.instructions.size,
    found: 0,
    elsewhere: 0,
    ran,
    missed: ran,
    formulas: { ...Object.fromEntries(NAMES.map((name) => [name, 0])), unknown: layer.instructions.size },
    examples: [],
  };
}

export async function analyse(name) {
  const test = caseNamed(name);
  const { script, seen, second, inputs, layers, given } = test;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-benchmark-'));
  const [first, other] = ['seen.js', 'second.js'].map((file) => path.join(folder, file));
  const result = { name, part: test.part, level: test.level, layers: [], says: [], program: null, problems: [] };
  const began = performance.now();
  let taken = 0;
  try {
    fs.writeFileSync(first, script(seen));
    fs.writeFileSync(other, script(second));
    const [open, openOther] = [vmOpener(null), vmOpener(null)];
    for (let n = 1; n <= Math.max(1, layers.length); n++) {
      const start = performance.now();
      let one;
      let made;
      try {
        one = await open(first, { layer: n });
        const against = await openOther(other, { layer: n }).catch((error) => {
          result.problems.push(`layer ${n}, second recording: ${error.message}`);
          return null;
        });
        made = one.code(1, against?.records);
      } catch (error) {
        result.problems.push(`layer ${n}: ${error.message}`);
      }
      taken += performance.now() - start;
      if (made) result.says.push(saysOf(one, made)); // Not counted, only held against what it said before
      const layer = layers[n - 1];
      if (layer) {
        const scored = made && scoreLayer(layer, inputs.map(given), one.lifted, made);
        result.layers.push(scored ?? nothing(layer, inputs.map(given)));
      }
      if (n === Math.max(1, layers.length)) {
        // What the analysis takes for granted and says so. A wrong answer can come from one of these.
        result.assumed = made?.assumed ?? [];
        const none = { right: 0, wrong: 0, broken: 0, unknown: inputs.length, examples: [] };
        result.program = made ? scoreProgram(made, one.lifted.globals, test, inputs) : none;
        result.lines = made?.code?.split('\n').length ?? 0;
        if (layer) result.fresh = scoreFresh(made, one?.lifted.globals, test, layer);
      }
      if (process.env.C1_SHOW) console.error(made?.code);
    }
    if ([...QUICK, ...UNSOLVED].includes(name)) {
      const [records] = await traceOf(script(seen), undefined, undefined, undefined, { isWhole: true });
      result.values = valuesOf(records);
    }
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
  result.seconds = Number((taken / 1000).toFixed(2));
  result.scoring = Number(((performance.now() - began - taken) / 1000).toFixed(2));
  result.megabytes = Math.round(process.resourceUsage().maxRSS / 1024);
  return result;
}

if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) {
  watchMemory(MOST_HELD, MOST_SECONDS);
  const result = await analyse(process.argv[2]);
  console.log(JSON.stringify(result));
}
