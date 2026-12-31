// Instructions that no step ever reached. The recording has a copy of the whole program (or the program is a text), and
// what each opcode does is known from other places, so these can be read as well. They were never tested.
import { evaluate, UNKNOWN, walk } from './formula.js';
import { isExplained } from './explain.js';
import { Ref } from './shadow.js';
import { heldBehind } from './untried-ways.js';

const str = JSON.stringify;
const MOST = 5000;

export class NeverRan {
  #program = null; // What is at an address
  #kinds = new Map(); // What was read there -> the opcode, or null if that depends on more
  constructor(lifted, explained, made) {
    this.explained = explained;
    this.made = made;
    this.left = MOST;
    const { memory, program } = made.run;
    // A key that changes with every read cannot be known for a place that was never reached.
    if (explained.operands.keys.size) return;
    if (typeof memory === 'string') this.#program = (at) => (at < memory.length ? memory.charCodeAt(at) : undefined);
    const copy = lifted.programs.filter((p) => p.object === program).at(-1);
    if (copy) this.#program = (at) => copy.elements[at];
    for (const { read, kind } of lifted.steps) {
      const known = this.#kinds.get(read.v);
      this.#kinds.set(read.v, known === undefined || known === kind ? kind : null);
    }
  }
  // Adds the instruction at an address, which the instruction `from` goes to on `way`. Gives its entry, or null.
  add(address, from, way) {
    const byte = this.#program?.(address);
    if (byte === undefined || Number.isNaN(byte) || !Number.isInteger(address) || !this.left) return null;
    const kind = this.#kinds.get(byte);
    const about = kind === undefined || kind === null ? null : this.explained.opcodes.get(kind);
    // What a number leads to is a state if the program puts handlers into other places.
    if (!about?.explained || !this.made.untried.handlers.isFixed) return null;
    const { blocksOf, wantedOf, run, starts, pointers, found } = this.made;
    const memory = starts[0].initial.copy();
    const here = memory.at({ pc: address, program: run.memory, opcode: Number.parseFloat(kind) });
    const read = here.read;
    here.read = (object, key) => (object === run.memory ? (this.#program(key) ?? UNKNOWN) : read(object, key));
    // Where a round of a loop reads is known when the loop is taken out, below.
    const wanted = wantedOf(kind).filter((f) => ![...walk(f)].some(([op]) => op === 'here' || op === 'at'));
    const operands = new Map(wanted.map((f) => [str(f), evaluate(f, here)]));
    // Something that only a run would tell.
    if ([...operands.values()].some((v) => v === UNKNOWN || v instanceof Ref || Number.isNaN(v))) return null;
    const program = { byteAt: (n) => this.#program(n) ?? UNKNOWN, program: run.memory };
    const holds = new Map(pointers.map((p) => [str(p), heldBehind(from, way, p, program)]));
    const heights = new Map(pointers.map((p) => [p, new Set([holds.get(str(p))])]));
    const node = {
      id: `${address}`, base: `${address}`, pc: address, at: 'start', opcode: Number.parseFloat(kind), kind, operands,
      count: 0, ways: blocksOf(kind).get('start'), bytes: { get: this.#program }, makes: null, runs: null,
      seen: new Set(), next: new Map(), pointers: heights, holds, handlers: null, leads: [], several: [],
    }; // prettier-ignore
    if (!node.ways?.every(isExplained)) return null;
    found.set(node.id, node);
    this.made.withoutLoops(node.id, node);
    if (node.ways.some((w) => typeof w.ends === 'string')) {
      found.delete(node.id);
      return null;
    }
    this.left--;
    return node;
  }
}
