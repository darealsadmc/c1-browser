// What a promise is settled with. A value goes into it in one function and comes out in another one that V8 starts by
// itself, after `await` or in a callback of then(), and nothing in the trace connects the two. So it is noted here
// which value every promise got. src/taint.js believes it when it is the value that came out.
import { spend } from './limit.js';
import { OTHER, Ref, isSame } from './shadow.js';

/** Numbers of V8's intrinsics, the first operand of InvokeIntrinsic. */
export const INTRINSIC = { await: 0, enter: 1, reject: 2, resolve: 3 };
const LONGEST = 1000; // Promises that are settled with a promise
const isRef = (v) => v instanceof Ref;
// An object that the trace says nothing about can be a promise.
const isPromise = (v) => isRef(v) && v.what === 'object' && !v.about;
const isScript = (v) => isRef(v) && v.what === 'function';

export class Promises {
  // Promise -> what is known of it, one of these:
  //   node: the value or promise it is settled with
  //   entries: Map place -> node, all() of these
  //   some: [node], race() or any() of these
  //   parts: [node], allSettled() of these, which gives a list of objects that hold what came out
  //   maker: the call of the browser that gave it
  #states = new Map();
  #resolvers = new Map(); // A function that settles a promise -> its state
  #waiting = new Map(); // Generator of an async function -> { nodes, code }, what it can wait for
  #reactions = new Map(); // Function, as "script:start" -> [{ nodes, states }], callbacks that did not run yet

  /** A call gave this object, which can be a promise. */
  gave(v, maker) {
    if (isPromise(v) && !this.#states.has(v.id)) this.#states.set(v.id, { maker });
  }
  #settle(v, what) {
    if (!isRef(v) || what.node?.v?.id === v.id) return; // Promise.resolve() of a promise gives the same one
    this.#states.set(v.id, what);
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
    if (isRef(generator?.v)) this.#waiting.set(generator.v.id, { nodes: [node], code });
  }
  ends(out, node) {
    this.#settle(out, { node });
  }
  // Whether `v` can be what comes out of this promise. Nobody knows that of one that the browser settles.
  #fits(node, v) {
    const out = this.settled(node);
    if (!out?.op) return true;
    return isSame(out.v, v) || out.v === OTHER || isPromise(out.v);
  }
  #fitting(nodes, v) {
    const those = nodes.filter((node) => this.#fits(node, v));
    return those.length ? those : nodes;
  }
  /**
   * Which of these generators can be the one that goes on with this value. When there are several, nothing tells them
   * apart, and from now on each of them waits for whatever one of them waited for.
   */
  runsWith(generators, v) {
    const those = generators.filter((id) => this.#waiting.get(id)?.nodes.some((node) => this.#fits(node, v)));
    if (those.length < 2) return those;
    const nodes = [...new Set(those.flatMap((id) => this.#waiting.get(id).nodes))];
    for (const id of those) this.#waiting.get(id).nodes = nodes;
    return those;
  }
  /** What the function that goes on can have waited for: [node]. */
  goesOn(generator, code, v) {
    const all = [...this.#waiting].filter(([, waits]) => waits.code === code).map(([id]) => id);
    const id = all.find((one) => one === generator?.v?.id) ?? this.runsWith(all, v)[0];
    const nodes = this.#waiting.get(id)?.nodes ?? [];
    this.#waiting.delete(id);
    return this.#fitting(nodes, v);
  }

  /** then(), catch(), finally() and the functions of Promise. False for anything else. */
  called({ name, self, given }, out, fieldsOf) {
    const [first] = given;
    if (isRef(self?.v) && self.v.what === 'native' && self.v.about === 'Promise') {
      const list = () => (isRef(first?.v) ? fieldsOf(first.v) : new Map());
      if (name === 'resolve' || name === 'reject') this.#settle(out, { node: first });
      else if (name === 'all') this.#settle(out, { entries: list() });
      else if (name === 'allSettled') this.#settle(out, { parts: [...list().values()] });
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
      if (isScript(first.v)) this.#reacts(first.v, { nodes: [self], states: [state] });
      state.node = null;
    }
    const failed = name === 'catch' ? first : name === 'then' ? given[1] : undefined;
    if (isScript(failed?.v)) this.#reacts(failed.v, { nodes: [self], states: [state] });
    return true;
  }
  #reacts({ about }, reaction) {
    if (!this.#reactions.has(about)) this.#reactions.set(about, []);
    this.#reactions.get(about).push(reaction);
  }
  hasReactions = (code) => this.#reactions.has(`${code.script}:${code.start}`);
  /**
   * The callback that was given `v`: { nodes, states }, the promises it can hang on and those it can settle. More than
   * one when the same function waits for several promises that can give this value.
   */
  reaction(code, v) {
    const all = this.#reactions.get(`${code.script}:${code.start}`) ?? [];
    const those = all.filter(({ nodes }) => !nodes.length || nodes.some((node) => this.#fits(node, v)));
    const [one] = those;
    if (!one) return undefined;
    if (those.length > 1) {
      const nodes = [...new Set(those.flatMap((r) => r.nodes))];
      const states = [...new Set(those.flatMap((r) => r.states))];
      for (const reaction of those) Object.assign(reaction, { nodes, states });
    }
    all.splice(all.indexOf(one), 1);
    return { nodes: this.#fitting(one.nodes, v), states: one.states };
  }
  /** What the callback gave. When it can settle several promises, each can have it. */
  gives({ states }, node) {
    if (states.length === 1) {
      states[0].node = node;
      return;
    }
    for (const state of states) {
      state.some ??= state.node ? [state.node] : [];
      state.some.push(node);
      state.node = null;
    }
  }

  /**
   * What comes out of a promise: a node, { entries }, { some } or { parts }, or { maker } when the browser settled it.
   * A value that is no promise is itself.
   */
  settled(node) {
    for (let n = 0; n < LONGEST && node; n++) {
      spend();
      const state = isRef(node.v) && this.#states.get(node.v.id);
      if (!state) return node;
      if (!state.node) return state;
      node = state.node;
    }
    return null;
  }
}
