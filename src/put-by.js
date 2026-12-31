// Who put each value into a text that a script handed out: the function that wrote it into the object, the list or
// the longer text it was sent in, and the calls that gave the readings in it. It watches while src/taint.js follows the
// values, because an object can hold something else later.
import { spend } from './limit.js';
import { deepFields } from './deep-fields.js';
import { isWayOut } from './equal-requests.js';
import { add } from './taint.js';

const MOST_NODES = 200_000; // Calculations behind one field that are looked through for its readings
const MOST_CALLERS = 5;
const MOST_LAYERS = 1000; // Texts inside each other. Objects can hold each other, so there has to be an end

/** What follow() takes as `watch`. `wanted(handed)` picks the texts; those get `fields`, see originsIn(). */
export class PutBy {
  #wanted;
  #taint;
  #frame = null;
  // From this step on, this run of a function. A run: { code, caller, at }, `at` is the step in which it was called.
  #steps = [];
  #runs = [];
  #run = new WeakMap();
  found = []; // Those, in order, also the constants that left the script
  // The same calculation goes through several functions of the browser on its way out. The text alone does not say
  // which one it is: a script can send the same twice, made of other readings each time.
  #known = new WeakMap();

  constructor(wanted) {
    this.#wanted = wanted;
  }
  begin(taint) {
    this.#taint = taint;
  }
  enter(frame, caller) {
    this.#run.set(frame, { code: frame.code, caller: this.#run.get(caller), at: this.#taint.shadow.steps });
  }
  at(frame) {
    if (frame === this.#frame) return;
    this.#frame = frame;
    this.#steps.push(this.#taint.shadow.steps);
    this.#runs.push(this.#run.get(frame));
  }
  constant(handed, node) {
    if (isWayOut(handed.to)) this.hand(handed, node);
  }
  hand(handed, node) {
    if (!this.#wanted(handed)) return;
    this.found.push(handed);
    const text = handed.pieces.map((p) => p.text).join('');
    let known = this.#known.get(node);
    if (known?.text !== text)
      this.#known.set(node, (known = { text, origins: this.#originsIn(text, node, handed.step) }));
    handed.origins = known.origins;
  }

  // For each field of deepFields(text): { ...field, sources, put, reads }. `put` is where() of the step in which it
  // was put there, with `writes` when that was a field of an object, `reads` are the calls that gave its readings:
  // [{ name, v, by }], or null when there are too many.
  #originsIn(text, node, step) {
    const inside = new Map([[text, node]]);
    const fields = deepFields(text);
    const origins = fields.map(({ layer, ...field }) => {
      // The script may have encoded it in its own way, letter by letter. The text before that is what has the fields.
      if (!inside.has(layer.text)) inside.set(layer.text, this.#taint.textIn(node, layer.text, MOST_NODES));
      const found = inside.get(layer.text);
      const { step: put, value, writes } = found ? this.#putAt(found, layer, step) : this.#putAt(node, field, step);
      const reads = value ? this.#taint.readsIn(value, MOST_NODES) : [];
      const where = this.#where(put);
      return {
        ...field,
        // A table that an encoder looks its letters up in makes every reading behind it a choice, but not before it.
        ...(found && { sources: this.#sourcesOf(found, layer) }),
        put: where && { ...where, writes: !!writes },
        reads: reads?.map((r) => ({ ...r, by: this.#where(r.step) })) ?? null,
      };
    });
    return Object.assign(origins, { isCut: fields.isCut });
  }
  // Reading -> how it went into these characters of a text.
  #sourcesOf(node, { from, to }) {
    const all = new Map();
    let at = 0;
    for (const { text, from: sources } of this.#taint.pieces(node)) {
      if (at < to && at + text.length > from) for (const [name, how] of sources) add(all, name, how);
      at += text.length;
    }
    return all;
  }
  // Goes from the whole text into what it was put together of, until a piece is the field and nothing else.
  #putAt(node, { from, to }, step) {
    let last = { step: node.step ?? step, value: node };
    let isPassed = true; // Whether nothing was put together since: then the whole text is no piece yet
    for (let layer = 0; layer < MOST_LAYERS && typeof last.value?.v === 'string'; layer++) {
      spend();
      const { value } = last;
      if (!isPassed && from === 0 && to === value.v.length) return last;
      const kid = this.#taint
        .kidsOf(value)
        ?.find((k) => k.start <= from && to <= k.end && (from < to || k.start === k.end));
      if (!kid) {
        // It was copied letter by letter, for example into bytes.
        const same = this.#sameIn(value);
        if (!same) return last;
        last = { ...last, value: same };
        isPassed = true;
        continue;
      }
      const [start, end] = [from - kid.start, to - kid.start];
      [from, to] = kid.map ? kid.map(start, end) : [start, end];
      // What only changed the letters or passed the text on did not put anything into it.
      const isAll = kid.start === 0 && kid.end === value.v.length;
      const writes = kid.put !== undefined || (isAll && last.writes);
      last = { step: kid.put ?? (isAll ? last.step : (value.step ?? last.step)), value: kid.node, writes };
      isPassed = isAll && kid.put === undefined;
    }
    return last;
  }
  #same = new WeakMap();
  #sameIn(value) {
    if (!this.#same.has(value)) this.#same.set(value, this.#taint.textIn(value, value.v, MOST_NODES));
    return this.#same.get(value);
  }
  // The function that ran in this step: { script, start, end, name, callers }, the one that called it first.
  #where(step) {
    let [low, high] = [0, this.#steps.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#steps[middle] <= step) low = middle + 1;
      else high = middle;
    }
    const run = this.#runs[low - 1];
    if (!run) return null;
    const callers = [];
    for (let up = run.caller; up && callers.length < MOST_CALLERS; up = up.caller) callers.push(placeOf(up));
    return { ...placeOf(run), callers };
  }
}
const placeOf = ({ code: { script, start, end, name } }) => ({ script, start, end, name });
