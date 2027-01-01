// Joins the data flow of the page (src/taint.js) with the steps of a VM: which instruction handed something to the
// browser, and at which instructions the readings in it were made. Both count the same steps of V8.
import { follow } from './taint.js';

// { handed, ended }, `ended` in words when the trace was too much to follow to its end. `handed` is
// [{ to, argument, path, step, run, pieces: [{ text, from: [{ name, how, steps }] }] }]. `step` is the VM step that
// was going on, or null if other code of the page sent it. `steps` are those of the VM that made this reading, none if
// other code did.
export function sentBy(view, records, limits) {
  const vmStep = (at) => stepOf(view, at);
  const { handed, read, ended } = follow(records, undefined, { limits });
  const steps = new Map([...read].map(([name, at]) => [name, [...at].map(vmStep).filter((n) => n !== null)]));
  const said = handed.map(({ step, to, argument, path, pieces }) => ({
    to,
    argument,
    path,
    step: vmStep(step),
    pieces: pieces.map(({ text, from }) => ({
      text,
      from: [...from].map(([name, how]) => ({ name, how, steps: steps.get(name) ?? [] })),
    })),
  }));
  return { handed: said, ended };
}
/**
 * The step of the VM that was going on at a step of V8, or null. A run stands still while one of its instructions calls
 * something, so the innermost run is the one that did it.
 */
export function stepOf({ states, lifted }, at) {
  const n = states.stepAt(at);
  if (n < 0) return null;
  for (let run = lifted.runs[states.step(n).run]; run; run = lifted.runs[run.parent?.run]) {
    if (at <= run.until) return stepIn(states, run, n);
  }
  return null;
}
// The last step of a run up to this one.
function stepIn(states, run, n) {
  while (n >= 0 && states.step(n).run !== run.index) n--;
  return n < 0 ? null : n;
}
