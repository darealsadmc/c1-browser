// What a promise is settled with. A value goes into it in one function and comes out in another one that V8 starts by
// itself, after `await` or in a callback of then(), and nothing in the trace connects the two. So it is noted here
// which value every promise got. src/taint.js believes it when it is the value that came out.
import { Ref, isSame } from './shadow.js';

/** Numbers of V8's intrinsics, the first operand of InvokeIntrinsic. */
export const INTRINSIC = { await: 0, enter: 1, reject: 2, resolve: 3 };
const LONGEST = 1000; // Promises that are settled with a promise
const isRef = (v) => v instanceof Ref;
const isScript = (v) => isRef(v) && v.what === 'function';

export class Promises {
  // Promise -> what is known of it, one of these:
  //   node: the value or promise it is settled with
  //   entries: Map place -> node, all() of these
  //   some: [node], race() or any() of these
  //   maker: the call of the browser that gave it
  #states = new Map();
  #resolvers = new Map(); // A function that settles a promise -> its state
  #waiting = new Map(); // Generator of an async function -> { node, code }, what it waits for
  #reactions = new Map(); // Function, as "script:start" -> [{ node, out }], callbacks that did not run yet

  /** A call gave this object, which can be a promise. */
  gave(v, maker) {
    if (isRef(v) && v.what === 'object' && !v.about && !this.#states.has(v.id)) this.#states.set(v.id, { maker });
  }
  #settle(v, what) {
    if (isRef(v)) this.#states.set(v.id, what);
  }
  /** `new Promise(run)`: `run` gets two functions, before anybody has the promise. `call` is the same for all three. */
  resolver(call, v) {
    if (isRef(v)) this.#resolvers.set(v.id, (call.state ??= {}));
  }
  made(call, v) {
    this.#settle(v, call?.state ?? {});
  }
  /** True when this function settles a promise. The first time counts. */
  resolves({ id }, [node]) {
    const state = this.#resolvers.get(id);
    if (state && !state.node) state.node = node ?? null;
    return Boolean(state);
  }

  /** An async function waits, goes on, or ends. `out` is its own promise. */
  waits(generator, node, code) {
    if (isRef(generator?.v)) this.#waiting.set(generator.v.id, { node, code });
  }
  ends(out, node) {
    this.#settle(out, { node });
  }
  /** Which of these generators goes on with this value, when several runs of one function wait. */
  runWith(generators, v) {
    return generators.find((id) => {
      const waits = this.#waiting.get(id);
      return waits && isSame(this.settled(waits.node)?.v, v);
    });
  }
  /** What the function that goes on had waited for. */
  goesOn(generator, code, v) {
    const all = [...this.#waiting].filter(([, waits]) => waits.code === code).map(([id]) => id);
    const id = all.find((one) => one === generator?.v?.id) ?? this.runWith(all, v);
    const node = this.#waiting.get(id)?.node;
    this.#waiting.delete(id);
    return node;
  }

  /** then(), catch(), finally() and the functions of Promise. False for anything else. */
  called({ name, self, given }, out, fieldsOf) {
    const [first] = given;
    if (isRef(self?.v) && self.v.what === 'native' && self.v.about === 'Promise') {
      const list = () => (isRef(first?.v) ? fieldsOf(first.v) : new Map());
      if (name === 'resolve') this.#settle(out, { node: first });
      else if (name === 'all') this.#settle(out, { entries: list() });
      else if (name === 'race' || name === 'any') this.#settle(out, { some: [...list().values()] });
      else return false;
      return true;
    }
    if (!/^(then|catch|finally)$/.test(name) || !isRef(self?.v)) return false;
    // It passes on what it got, unless a callback gives something else.
    const state = { node: self };
    this.#settle(out, state);
    if (name === 'then' && isRef(first?.v)) {
      const resolver = this.#resolvers.get(first.v.id);
      if (resolver) resolver.node ??= self;
      if (isScript(first.v)) this.#reacts(first.v, { node: self, state });
      state.node = null;
    }
    const failed = name === 'catch' ? first : name === 'then' ? given[1] : undefined;
    if (isScript(failed?.v)) this.#reacts(failed.v, { state });
    return true;
  }
  #reacts({ about }, reaction) {
    if (!this.#reactions.has(about)) this.#reactions.set(about, []);
    this.#reactions.get(about).push(reaction);
  }
  hasReactions = (code) => this.#reactions.has(`${code.script}:${code.start}`);
  /** The callback that was given `v`: { node, state }, the promise it hangs on and the one it settles. */
  reaction(code, v) {
    const all = this.#reactions.get(`${code.script}:${code.start}`) ?? [];
    const is = ({ node }) => node && isSame(this.settled(node)?.v, v);
    const at = Math.max(all.findIndex(is), 0);
    return all.splice(at, 1)[0];
  }

  /**
   * What comes out of a promise: a node, { entries } or { some }, or { maker } when the browser settled it. A value that
   * is no promise is itself.
   */
  settled(node) {
    for (let n = 0; n < LONGEST && node; n++) {
      const state = isRef(node.v) && this.#states.get(node.v.id);
      if (!state) return node;
      if (!state.node) return state;
      node = state.node;
    }
    return null;
  }
}
