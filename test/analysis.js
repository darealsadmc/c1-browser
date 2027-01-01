// The analysis of a VM as the tests ask it: its place is chosen, its program read, and then the code is run. All of it
// is done by the core, see src/open-vm.js.
import assert from 'node:assert/strict';
import { NoVm, OpenTrace } from '../src/open-vm.js';
import { BOUND } from '../src/platform.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';

/** An object of the recorded script: its number, `what` it is and something `about` it */
export class Ref {
  constructor(id, what, about) {
    Object.assign(this, { id, what, about });
  }
}

/**
 * The VM of a trace. `which`: its place, if a person names one. `megabytes`: what the analysis may hold once the trace
 * was read. The rest: see src/open-vm.js. If there is none,
 * `isNone` is true and the reading says why.
 */
export async function vmOf(records, { which = 0, runScript = resultOf, orFirst, choices, megabytes, ...limits } = {}) {
  const trace = new OpenTrace(records, limits);
  const before = BOUND.megabytes;
  try {
    BOUND.megabytes = megabytes ?? before;
    return await trace.choose({ which, runScript, orFirst, choices });
  } catch (e) {
    if (!(e instanceof NoVm)) throw e;
    return { isNone: true, reading: { candidates: [], ...e.reading, state: 'none', why: [e.message] } };
  } finally {
    BOUND.megabytes = before;
  }
}
/** An answer about a trace without a VM: see `Opened::ask` in core/src/opened.rs */
export const askedOf = (records, what, limits) => new OpenTrace(records, limits).core.ask(what);
/** A trace of a script with a copy of the program that its VM reads, which shows what no step reached */
export async function withProgram(script) {
  const [first] = await traceOf(script);
  const { about } = await vmOf(first, { orFirst: true });
  return (await traceOf(script, about.dispatch.fetch))[0];
}
/** The VM at the first place of a trace, whatever speaks against it. Its program is not run to check it. */
export const unrunVm = (records, which = 1) => vmOf(records, { which, runScript: null });
/**
 * The VM of a script with a copy of its program in the trace, which shows the instructions that did not run as well.
 * Nothing is run to check it.
 */
export const wholeVmOf = async (script) => unrunVm(await withProgram(script));
/**
 * The VM of a script whose program is changed before it is checked, as if the lift had been wrong: what the check finds
 * is in the reading. `change(text)` gets the text of a whole function `vm` and gives another one.
 */
export async function wronglyRead(script, change) {
  const [records] = await traceOf(script);
  let changed = 0;
  const runScript = (source, how) => {
    const wrong = source.replace(/^function vm\([\s\S]*?^\}/m, (text) => {
      const other = change(text);
      changed += Number(other !== text);
      return other;
    });
    return resultOf(wrong, how);
  };
  const vm = await vmOf(records, { which: 1, runScript });
  assert.ok(changed, 'the program was not changed');
  return vm;
}
/** The questions about its steps, each by the name that core/src/view/asked.rs has for it */
export const viewOf = (vm) => ({
  meta: vm.meta,
  roles: vm.meta.roles,
  ...Object.fromEntries(
    ['step', 'changes', 'near', 'value', 'origin', 'uses'].map((what) => [what, (...asked) => vm.ask(what, ...asked)]),
  ),
  does: (step) => vm.ask('step', step).does,
  wrote: (step) => vm.ask('step', step).wrote,
  putBy: (...asked) => vm.putBy(...asked),
});
/** Whether the program gave for the recorded input what the script gave */
export const isRecorded = ({ reading }) => /^(checked|fits|fixed|assumed|differs)$/.test(reading.state);

const valueOf = ({ js, id, what, about }) => (id === undefined ? (0, eval)(`(${js})`) : new Ref(id, what, about));
/**
 * The program of a run, 1 for the first: { code, params: [{ name, value, key }], … }, see core/src/view/code.rs. What
 * a parameter got is its value, or a Ref for an object. `key`: which entry of a list it was. `initial.cells`: what lay
 * in the objects that the program began with, such as `17.0` -> 4. `code` is empty if there is no VM.
 */
export function programOf(vm, run = 1, other = null) {
  if (vm.isNone) return { code: '', params: [] };
  const script = vm.script(run, other);
  const held = ({ of, key, ...one }) => [`${of}.${key}`, one.js || one.id !== undefined ? valueOf(one) : null];
  const params = script.params.map(({ name, key, ...one }) => ({
    name,
    value: valueOf(one),
    ...(key !== undefined && { key }),
  }));
  return { ...vm.code(run, other), params, initial: { cells: new Map(script.cells.map(held)) } };
}

/**
 * The script that C1 makes of a VM, with the objects of the recording around its program and other inputs in them:
 * `others` where `recorded` were. Each is a number or a text, and no other parameter has it. One that is no parameter
 * has to be the only such number in those objects. The last line is the call.
 */
export function given(vm, recorded, others) {
  const { source, params } = vm.script(1);
  const isParam = (text) => params.some(({ js }) => js === text);
  const all = new Map(recorded.map((v, n) => [JSON.stringify(v), String(JSON.stringify(others[n]))]));
  const other = (text, isHeld) => (all.has(text) && isParam(text) !== isHeld ? all.get(text) : text);
  // Lines at the margin put into memory what lay there, and the program is a function with its lines further in.
  const put = (line) => line.replace(/^(\S.* = )([^;]+);$/, (_, at, v) => `${at}${other(v, true)};`);
  const lines = source.split('\n').map(put);
  const call = lines.pop().replaceAll(/"(?:[^"\\]|\\.)*"|(?<![\w.])[\d.]+(?![\w.])/g, (text) => other(text, false));
  return [...lines, call].join('\n');
}
