// Who put a value into an object of a VM when no instruction of the VM did it: the function that filled the program or
// a table before the VM began, or one that changed a cell while it ran. The links (src/links.js) know the last writer
// of every read, so the whole trace is read once with plain values, and all cells are answered together.
import { Links, MAYBE, NOBODY } from './links.js';
import { Ref } from './shadow.js';

const isEqual = (a, b) => Object.is(a, b) || (a instanceof Ref && a.id === b?.id);

export class WhoPut {
  #asked = new Map(); // Cell -> { all: [{ from, to, v, answer }] in the order of their steps, next }
  #links = null;
  constructor(records, states) {
    this.records = records;
    states.places.forEach(({ key, first, seen }, id) => {
      if (!/^\d+\./.test(key)) return; // Variables and registers have no object that the links could be asked for
      const asked = [];
      const ask = (step, v) => asked.push({ ...spanOf(states, step), v, answer: null });
      if (first >= 0) ask(seen, states.beginning(id));
      for (const { step, v, how } of states.history(id)) if (how === 'outside') ask(step, v);
      if (asked.length) this.#asked.set(key, { all: asked, next: 0 });
    });
  }
  /**
   * { code, isCertain, why }: the function (from codesOf()) that put `v` into a cell which a step of the VM found
   * there, or null if nobody who was seen did, as with a literal. If it is not certain, it is the last function that
   * could have changed it, and `why` a word for how, such as `fill`. Undefined if the read was not found again.
   */
  of(cell, step, v) {
    const { check } = (this.#links ??= this.#read());
    const found = this.#asked.get(cell)?.all.find((a) => a.step === step && isEqual(a.v, v));
    if (!found?.answer) return undefined;
    const { writer, kind, why } = found.answer;
    const code = writer === NOBODY ? null : check.codeOf(writer);
    return { code, isCertain: kind !== MAYBE, ...(why && { why }) };
  }
  /** Every question: [{ cell, step, v }]. */
  get questions() {
    return [...this.#asked].flatMap(([cell, { all }]) => all.map(({ step, v }) => ({ cell, step, v })));
  }
  #read() {
    const links = new Links(this.records, undefined, {
      wants: ({ id }, key) => this.#asked.has(`${id}.${String(key)}`),
      told: ({ id }, key, answer) => {
        const at = links.check.steps;
        const asked = this.#asked.get(`${id}.${String(key)}`);
        // The first read in the span that gave the value. Later ones can see what the VM itself wrote meanwhile.
        while (asked.all[asked.next]?.to < at) asked.next++;
        const one = asked.all[asked.next];
        if (!one || one.from > at || !isEqual(one.v, answer.v)) return;
        one.answer = answer;
        asked.next++;
      },
    });
    return links.run();
  }
}

// The steps of V8 in which a step of the VM ran. Its opcode was read at the end of the one before.
function spanOf(states, step) {
  return {
    step,
    from: step > 0 ? states.step(step - 1).at : 0,
    to: step + 1 < states.length ? states.step(step + 1).at : Infinity,
  };
}
