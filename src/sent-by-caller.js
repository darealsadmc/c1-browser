// Whether the code around a VM sends what the VM gave it: returned, left in a list or a variable, or handed to one of
// its functions. The data flow of the page (src/taint.js) is followed with the VM as the only source that is asked for.
import { follow, followInCore, threadsOf } from './taint.js';

const VM = 'the VM';
// What src/taint.js calls the places from which something leaves the page. An address of an image is a request too.
const SENT =
  /(^|\.)(sendBeacon|fetch|send|postMessage|setRequestHeader)$|^((XMLHttpRequest|Window)\.)?open$|^Location\.(assign|replace)$|\.src =$|^(Location\.href|\w+\.location) =$/;
const KEPT = /\.cookie =$/;

// Tells the functions of the VM from the others in a walk over the same steps, and with them who made a value.
class Makers {
  #strangers;
  #began = new Map(); // Frame of an interpreter -> the step of V8 where its first run began
  #mine = new Set(); // Frames that are open and belong to the VM
  #byVm = new WeakMap(); // Value -> whether the VM made it
  constructor(lifted) {
    this.#strangers = lifted.strangers;
    for (const { frame, from } of lifted.runs)
      this.#began.set(frame, Math.min(from, this.#began.get(frame) ?? Infinity));
  }
  enter(frame, caller) {
    // The lift knows which functions carry out instructions and which only are called by one.
    const isInside = this.#mine.has(caller?.id) && !this.#strangers.has(frame.id);
    if (isInside || this.#began.has(frame.id)) this.#mine.add(frame.id);
  }
  leave = (frame) => this.#mine.delete(frame.id);
  isVm = (frame, step) => this.#mine.has(frame.id) && step >= (this.#began.get(frame.id) ?? 0);
  saw(node, isByVm) {
    if (!this.#byVm.has(node)) this.#byVm.set(node, isByVm);
  }
  isByVm = (node) => this.#byVm.get(node) === true;
}

/**
 * { sent, kept, ended }: the places to which code outside of the VM handed something made of what the VM gave, each
 * `{ to, argument, path, isSure }` once, those of a cookie in `kept`. Not sure is one that got an object of which only
 * something is known to come from the VM. `ended`, in words, when the trace was too much to follow to its end.
 * `leaves` says which names of src/taint.js count as sending.
 */
export function sentByCaller(lifted, records, { limits, leaves = SENT } = {}) {
  const [sent, kept] = [new Map(), new Map()];
  const take = ({ to, argument, path, pieces }, isInVm) => {
    const list = leaves.test(to) ? sent : KEPT.test(to) ? kept : null;
    if (isInVm || !list) return;
    const how = new Set(pieces.map(({ from }) => from.get(VM)));
    if (!how.has('value') && !how.has('maybe')) return;
    const key = JSON.stringify([to, argument, path]);
    list.set(key, { to, argument, path, isSure: how.has('value') || !!list.get(key)?.isSure });
  };
  const said = followInCore(records, threadsOf(records)[0], { vm: lifted, limits });
  for (const one of said?.handed ?? []) take(one, one.inVm);
  const { ended } = said ?? watchedFor(lifted, records, take, limits);
  return { sent: [...sent.values()], kept: [...kept.values()], ...(ended && { ended }) };
}
// The same without a core.
function watchedFor(lifted, records, take, limits) {
  const makers = new Makers(lifted);
  let taint;
  let isInVm = false;
  const watch = {
    begin: (it) => {
      taint = it;
    },
    enter: (frame, caller) => makers.enter(frame, caller),
    leave: (frame, caller) => {
      makers.leave(frame);
      isInVm = !!caller && makers.isVm(caller, taint.shadow.steps);
    },
    // What a function is given was there before it.
    put: (node) => makers.saw(node, false),
    at: (frame) => {
      isInVm = makers.isVm(frame, taint.shadow.steps);
      makers.saw(frame.acc, isInVm);
    },
    nameOf: (node) => (makers.isByVm(node) ? VM : null),
    hand: (handed) => take(handed, isInVm),
  };
  return follow(records, undefined, { watch, limits });
}
