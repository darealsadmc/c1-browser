// Runs the steps of the clean-up (src/deobfuscate.js) so that one that fails takes none of the others down. A round
// counts only when its text is a script again. If not, it begins again from the script before it, and its steps are
// added one after the other: the one with which it fails is left out from then on. The answer names every failure.
// A text that reads a name from outside that the script before it did not is no good either: that name was removed.
import path from 'node:path';

const ROUNDS = 60;

// What the steps note down. A round that fails must leave none of it.
const copyOf = ({
  counts,
  notes,
  wanted,
  spent,
  unsure,
  decoders,
  left,
  calledHere,
  unwatched,
  isCopied,
  origins,
}) => ({
  counts: { ...counts },
  notes: [...notes],
  wanted: new Map(wanted),
  spent: new Set(spent),
  unsure: new Set(unsure),
  decoders: new Map(decoders),
  left,
  isCopied,
  calledHere: calledHere && new Set(calledHere),
  unwatched: unwatched && new Set(unwatched),
  pieces: origins.pieces,
});
/** Gives a function that sets `state` back to what it is now. */
export function remember(state) {
  const before = copyOf(state);
  return () => {
    const { pieces, ...rest } = copyOf({ ...before, origins: before });
    Object.assign(state, rest);
    state.origins.pieces = pieces;
  };
}

// Where in C1 an error comes from. Its message can hold names of the page, so it is not told.
function sourceOf({ name, stack }) {
  const [, file, line] = /[\\/]src[\\/]([\w-]+\.js):(\d+)/.exec(stack ?? '') ?? [];
  return file ? `${name} at src/${path.basename(file)}:${line}` : name;
}

export class Failures {
  #notes = new Map(); // By step and place, because a loop fails again in every round
  constructor(state) {
    this.state = state;
  }
  get notes() {
    return [...this.#notes.values()];
  }
  /** `at`: a position in the text that `state.origins` speaks of now. */
  add(step, error, at, became = 'it was left out, and the code stayed as it was before it') {
    const { origins } = this.state;
    const isKnown = origins?.isOn && at !== undefined;
    const near = isKnown ? ` near ${placeIn(origins.text, origins.pieces.at(at).from)} of the original` : '';
    const what = error.fault ?? sourceOf(error);
    this.#notes.set(`${step} ${near} ${what}`, `the step ${step} failed${near} (${what}): ${became}`);
  }
}
function placeIn(text, position) {
  const before = text.slice(0, position);
  const start = before.lastIndexOf('\n') + 1;
  return `${before.split('\n').length}:${position - start + 1}`;
}

/** Carries out one part that is no step of a round. `other` gives what counts instead when it fails. */
export async function guarded(state, name, work, other) {
  const back = remember(state);
  try {
    return await work();
  } catch (error) {
    back();
    state.failures.add(name, error, error.at);
    return other();
  }
}

/**
 * `make(text, before)` reads a script and gives a round for it, or throws an error with `fault` and `at` when it is no
 * good after the round `before`.
 */
export class Steps {
  #out = new Set();
  /** `settle(text)`: what is still to do with the text of a round before it is read. */
  constructor(make, state, settle = (text) => text) {
    Object.assign(this, { make, state, settle });
  }
  rounds(text, all) {
    const { state } = this;
    let round = this.make(text);
    for (let n = 0; n < ROUNDS; n++) {
      const back = remember(state);
      const steps = all.filter((step) => !this.#out.has(step));
      let { next, error } = this.#once(round, steps);
      if (error) next = this.#oneByOne(round.text, steps, back);
      if (!next) return round.text;
      round = next;
    }
    state.notes.push(`stopped after ${ROUNDS} rounds, more could be done`);
    return round.text;
  }
  // { next }: the round after this one, or null when nothing changed. { error, step, at }: it failed.
  #once(round, steps) {
    const { state } = this;
    state.wanted.clear();
    const pieces = state.origins.pieces;
    let running;
    try {
      // One step after the other, but those that do not touch the same nodes share a round.
      for (const step of steps) {
        running = step;
        round.at = undefined;
        step(round);
      }
      running = null;
      if (!round.change.size) return { next: null };
      const text = this.settle(state.origins.take(round.change.of(round.scope.ast)));
      return { next: text === round.text ? null : this.make(text, round) };
    } catch (error) {
      // `fault`: something is wrong with the new text, everything else is about the one before.
      const at = error.fault ? error.at : (error.node?.start ?? (running ? round.at : undefined));
      if (!error.fault) state.origins.pieces = pieces;
      return { error, at };
    }
  }
  #oneByOne(text, steps, back) {
    const good = [];
    for (const step of steps) {
      back();
      const { error, at } = this.#once(this.make(text), [...good, step]);
      if (!error) good.push(step);
      else {
        this.#out.add(step);
        this.state.failures.add(step.name, error, at);
      }
    }
    back();
    return this.#once(this.make(text), good).next;
  }
}
