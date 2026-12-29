// Whether the variables that two functions take from outside belong to each other. Two functions with the same tree do
// not do the same when one of them calls or reads something else there. src/code-compare.js asks.
import { GUESS } from './pairing.js';
import { below, isFunction } from './scopes.js';

const LONG_NAME = 4; // Letters. A minifier gives shorter names, and those say nothing

/** The function that a variable belongs to. */
export const homeOf = (variable) => variable.scope.body.node;
/** The function that a variable stands for, if it is declared as one. A parameter is declared `at` its function. */
export const codeOf = (v) =>
  /^(function|name)$/.test(v.kind) && isFunction(v.at) ? v.at : isFunction(v.init) ? v.init : null;

const isClass = (v) => /^Class/.test(v.init?.type);
const methodsOf = (node) => node.body.body.map((x) => x.value).filter(isFunction);

// What a declaration says without the names of variables, or null when that is nothing special.
function signOf(variable, { scopes }) {
  const home = homeOf(variable);
  const place = home.params?.findIndex((p) => variable.declared.some((id) => p.start <= id.start && id.end <= p.end));
  if (place >= 0) return `parameter ${place} of ${home.params.length}: ${wordsOf(home.params[place], scopes)}`;
  const words = variable.init ? wordsOf(variable.init, scopes) : '';
  return /'|\./.test(words) ? words : null;
}
function wordsOf(node, scopes) {
  if (node.type === 'Identifier') return scopes.of.get(node) ? 'variable' : `.${node.name}`;
  if (node.type === 'Literal' || node.type === 'TemplateElement') return `'${node.raw ?? node.value?.raw}'`;
  return `${node.type} ${node.operator ?? ''}(${below(node).map((x) => wordsOf(x, scopes)).join(' ')})`; // prettier-ignore
}

export class Belongs {
  #sides;
  #pairs; // Function of the first script -> { to, how, isSameShape }
  #back = new Map();
  #found = new Map();
  #signs = [new Map(), new Map()];
  /** `votes(v, w, not)`: how often they stand at the same place in other functions, { both, others }. */
  constructor(a, b, pairs, votes) {
    this.#sides = [a, b];
    this.votes = votes;
    this.#pairs = new Map(pairs.map((p) => [p.from, p]));
    for (const p of pairs) this.#back.set(p.to, p.from);
  }
  /** 'yes', 'no', or 'unknown' when nothing tells. `pair`: the functions that ask, which are no witness. */
  ask(v, w, pair) {
    if (!this.#found.has(v)) this.#found.set(v, new Map());
    const known = this.#found.get(v);
    if (!known.has(w)) known.set(w, this.#told(v, w));
    if (known.get(w) !== 'unknown') return known.get(w);
    const { both, others } = this.votes(v, w, pair);
    return both > 0 && !others ? 'yes' : 'unknown';
  }
  #told(v, w) {
    const [a, b] = this.#sides;
    const [f, g] = [codeOf(v), codeOf(w)];
    if (f && g) return this.#paired(a.numbers.get(f), b.numbers.get(g));
    if (f || g) return 'unknown';
    if (isClass(v) && isClass(w)) {
      const told = this.#byMethods(v.init, w.init);
      if (told) return told;
    }
    const [home, other] = [a.numbers.get(homeOf(v)), b.numbers.get(homeOf(w))];
    const homes = this.#paired(home, other);
    if (homes !== 'yes') return homes;
    const pair = this.#pairs.get(home);
    if (pair.isSameShape) {
      return a.functions[home].locals.indexOf(v) === b.functions[other].locals.indexOf(w) ? 'yes' : 'no';
    }
    return this.#byName(v, w, home, other) ?? this.#bySign(v, w, home, other) ?? 'unknown';
  }
  // Whether two functions are a pair. Only pairs that are more than a guess say that another one is not.
  #paired(from, to) {
    const mine = this.#pairs.get(from);
    if (mine?.to === to) return 'yes';
    const isSure = (pair) => pair && pair.how !== GUESS;
    return isSure(mine) || isSure(this.#pairs.get(this.#back.get(to))) ? 'no' : 'unknown';
  }
  // Two classes belong together when their methods do.
  #byMethods(one, two) {
    const [a, b] = this.#sides;
    const inside = (side, node) => methodsOf(node).map((x) => side.numbers.get(x));
    const theirs = new Set(inside(b, two));
    const to = inside(a, one).flatMap((n) => this.#pairs.get(n)?.to ?? []);
    if (!to.length) return null;
    return to.filter((n) => theirs.has(n)).length * 2 > to.length ? 'yes' : 'no';
  }
  // Names that nobody shortened, when both versions have them once.
  #byName(v, w, home, other) {
    const [a, b] = this.#sides;
    const count = (side, n, name) => side.functions[n].locals.filter((x) => x.name === name).length;
    const isKept = (name) => name.length >= LONG_NAME && count(a, home, name) === 1 && count(b, other, name) === 1;
    if (v.name === w.name) return isKept(v.name) ? 'yes' : null;
    return isKept(v.name) || isKept(w.name) ? 'no' : null;
  }
  // Declarations that only one variable has on each side.
  #bySign(v, w, home, other) {
    const [mine, theirs] = [this.#signsOf(0, home), this.#signsOf(1, other)];
    const [s, t] = [mine.of.get(v), theirs.of.get(w)];
    const isAlone = (sign) => sign && mine.all.get(sign)?.length === 1 && theirs.all.get(sign)?.length === 1;
    if (s === t) return isAlone(s) ? 'yes' : null;
    return isAlone(s) || isAlone(t) ? 'no' : null;
  }
  #signsOf(side, n) {
    if (!this.#signs[side].has(n)) {
      const script = this.#sides[side];
      const of = new Map(script.functions[n].locals.map((v) => [v, signOf(v, script)]));
      this.#signs[side].set(n, { of, all: Map.groupBy(of.keys(), (v) => of.get(v)) });
    }
    return this.#signs[side].get(n);
  }
}
