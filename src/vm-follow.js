// Follows a value of a VM through the instructions of its program: back to what it was made of, and forward to what it
// was used for. Every link is a formula that gave exactly the value that was seen, or it is told as unknown.
//
// A node is one write of one place: { step, part, key }. A step has parts when its handler has loops of its own.
import { evaluate, text, UNKNOWN } from './formula.js';
import { browserUses } from './purpose.js';
import { isCode, isPureName, OTHER, Ref } from './shadow.js';

const MOST = 20_000; // Nodes. A hash over a long text has some for each character

export class Follower {
  #reads = null; // Place -> the steps that read it, in order
  #whole = new Map(); // Step -> its parts
  constructor(lifted, moments) {
    Object.assign(this, { lifted, moments, states: lifted.states });
    this.browser = browserUses(lifted).names; // Number of an object -> its path, such as navigator
    // The runs that a step started.
    this.started = new Map();
    for (const run of lifted.runs) {
      if (!run.parent) continue;
      const { n } = run.parent.step;
      this.started.set(n, [...(this.started.get(n) ?? []), run]);
    }
  }

  // ---- What a formula was made of
  parts(n) {
    if (!this.#whole.has(n)) this.#whole.set(n, this.moments.parts(n));
    return this.#whole.get(n);
  }
  // The places and results a formula needs: [{ key } | { call } | { constant } | { unknown }], each with `how`:
  // 'value' if it went into the calculation, 'choice' if it only picked which cell was read.
  inputs(f, at, how = 'value', out = []) {
    const [op, a, b] = f;
    if (op === 'num') return out;
    if (['op', 'next', 'at', 'pc', 'to', 'opcode', 'here'].includes(op)) out.push({ operand: evaluate(f, at), how });
    else if (op === 'var') out.push({ key: this.moments.keyOf(a, this.lifted.runs[at.run]), how });
    else if (op === 'result') out.push({ call: a, how });
    else if (op === 'given' || op === 'fresh' || op === 'guest') {
      if (op === 'given' || a === 'unknown') out.push({ unknown: true, how });
    } else if (op === 'object') out.push({ object: at.object(a), how });
    else if (op === 'global') out.push({ global: a, how });
    else if (op === 'cell' || op === 'char') {
      const [holder, key] = [evaluate(a, at), evaluate(b, at)];
      // The list says where to look, and only a list that was picked itself matters.
      this.inputs(b, at, 'choice', out);
      if (holder instanceof Ref && key !== UNKNOWN) out.push({ key: `${holder.id}.${String(key)}`, holder, how });
      else if (typeof holder === 'string') this.inputs(a, at, how, out);
      else out.push({ unknown: true, how });
    } else if (op === 'call') for (const g of f.slice(2)) this.inputs(g, at, how, out);
    else for (const g of f.slice(1)) if (Array.isArray(g)) this.inputs(g, at, how, out);
    return out;
  }
  // The write that a part of a step finds at a place: { step, part, key }, or null for what was there before.
  #before(key, step, part) {
    const parts = this.parts(step) ?? [];
    for (let p = part - 1; p >= 0; p--) if (parts[p].effects.some((e) => e.key === key)) return { step, part: p, key };
    const id = this.states.id(key);
    const by = id === undefined ? null : this.states.writer(id, step);
    if (!by) return null;
    if (by.how === 'outside') return { step: by.step, part: -1, key };
    const those = this.parts(by.step) ?? [];
    return { step: by.step, part: those.findLastIndex((q) => q.effects.some((e) => e.key === key)), key };
  }

  // ---- Back
  // { nodes, ends, isCut } of the value that a place held when a step began. `nodes`: the first is the value itself,
  // each { step, key, v, f, at, from: [{ node | end, how }] }. `ends`: what is not made by the VM.
  back(key, step) {
    const search = new Search();
    this.#backTo(search, this.#before(key, step, 0), { key, step });
    return this.#searched(search);
  }
  // The same for a formula of one step, such as what a call was given.
  backFrom(f, step, part = 0) {
    const search = new Search();
    const at = this.#at(step, part);
    search.add('start', { step, key: null, v: evaluate(f, at), f, at, part });
    return this.#searched(search);
  }
  #at(step, part) {
    return { ...this.parts(step)[part].at, run: this.states.step(step).run };
  }
  #searched(search) {
    for (let n = 0; n < search.nodes.length && n < MOST; n++) {
      const node = search.nodes[n];
      if (!node.f) continue;
      for (const input of this.inputs(node.f, node.at)) {
        const link = this.#link(search, node, input);
        if (link) node.from.push({ ...link, how: input.how });
      }
    }
    const { nodes, ends } = search;
    return { nodes: nodes.slice(0, MOST), ends: [...ends.values()], isCut: nodes.length > MOST };
  }
  #link(search, node, input) {
    const { step, part } = node;
    if ('operand' in input) return search.end({ kind: 'constant', step, v: input.operand });
    if (input.object) return null; // Which list it is says nothing about the value
    if (input.global) return search.end({ kind: 'reading', step, name: input.global });
    if (input.unknown) return search.end({ kind: 'unknown', step });
    if ('call' in input) return this.#calledBy(search, node, input.call);
    return this.#backTo(search, this.#before(input.key, step, part), { key: input.key, step, v: this.#held(input.key, step) }); // prettier-ignore
  }
  #held(key, step) {
    const id = this.states.id(key);
    return id === undefined ? undefined : this.states.value(id, step)?.v;
  }
  #backTo(search, write, { key, step, v = this.#held(key, step) }) {
    if (!write) return this.#atFirst(search, key, step, v);
    if (write.part < 0) return search.end({ kind: 'outside', step: write.step, key, v });
    const e = this.parts(write.step)[write.part].effects.findLast((x) => x.key === key);
    const node = { step: write.step, part: write.part, key, v: e.v, f: e.f, at: this.#at(write.step, write.part) };
    return search.add(`${write.step}/${write.part}/${key}`, node);
  }
  // What was there before the VM wrote anything: a field of the browser, a constant, or what a run was given.
  #atFirst(search, key, step, v) {
    const [, holder, field] = /^(\d+)\.(.*)$/s.exec(key) ?? [];
    const id = Number(holder);
    if (holder && this.browser.has(id)) return search.end({ kind: 'reading', step, name: `${this.browser.get(id)}.${field}`, v }); // prettier-ignore
    const run = this.lifted.runs[this.states.step(step).run];
    const given = run.parent ? this.#argument(run, id, key, v) : null;
    if (given === null) return search.end({ kind: holder && id === run.program ? 'constant' : 'beginning', key, step, v }); // prettier-ignore
    // A run inside another one: go on in the instruction that called it.
    const { n } = run.parent.step;
    const [part, call] = this.#callOf(n, run) ?? [];
    const f = call && argumentsOf(call.f)[given];
    if (!f) return search.end({ kind: 'beginning', key, step, v });
    return search.add(`${n}/${part}/argument ${given} of ${run.index}`, { step: n, part, key: null, v, f, at: this.#at(n, part) }); // prettier-ignore
  }
  // Which argument of its call a run finds at a place, or null.
  #argument({ values, newest }, holder, key, v) {
    if (!values) return null;
    const [, own] = /\.a(\d+)$/.exec(key) ?? [];
    const [, field] = /^\d+\.(\d+)$/.exec(key) ?? [];
    const n = own ?? (holder > newest ? field : undefined);
    if (n === undefined) return null;
    if (Object.is(values[Number(n) + 1], v)) return Number(n);
    // The interpreter often takes other things as well, and the arguments somewhere behind them.
    const only = values.flatMap((x, k) => (k && Object.is(x, v) ? [k - 1] : []));
    return own && only.length === 1 ? only[0] : null;
  }
  #callOf(n, run) {
    const parts = this.parts(n) ?? [];
    let before = run.parent.call;
    for (const [part, { calls }] of parts.entries()) {
      if (before < calls.length) return [part, calls[before]];
      before -= calls.length;
    }
    return null;
  }
  // What a call gave: made of its arguments if it is a function of the language, else a reading or another run.
  #calledBy(search, { step, part }, n) {
    const call = this.parts(step)[part].calls[n];
    const inner = (this.started.get(step) ?? []).find((run) => Object.is(run.got ?? run.gave, call?.v));
    const last = inner && this.#lastOf(inner);
    if (last) return search.add(`${last.step}/returned`, last);
    if (!call) return search.end({ kind: 'unknown', step });
    const name = this.nameOf(call, step);
    const node = { step, part, key: null, v: call.v, f: call.f, at: this.#at(step, part), call: name };
    const link = search.add(`${step}/${part}/call ${n}`, node);
    if (!isLanguage(call) || this.browser.has(call.callee?.id)) node.from.push({ ...search.end({ kind: 'reading', step, name: `${name}()`, v: call.v }), how: 'value' }); // prettier-ignore
    return link;
  }
  // The return of a run, as a node.
  #lastOf(run) {
    const { states } = this;
    this.lasts ??= new Map(Array.from({ length: states.length }, (_, n) => [states.step(n).run, n]));
    const step = this.lasts.get(run.index);
    const parts = this.parts(step);
    const part = (parts?.length ?? 0) - 1;
    const f = parts?.[part]?.ends?.returns;
    return f ? { step, part, key: null, v: run.gave, f, at: this.#at(step, part) } : null;
  }
  // navigator.sendBeacon, or what is known of the function that was called.
  nameOf({ f, callee }, step) {
    const id = callee instanceof Ref ? callee.id : undefined;
    if (this.browser.has(id)) return this.browser.get(id);
    if (f[0] === 'call' && typeof f[1] === 'string') return f[1];
    if (f[0] === 'new') return `new ${f[1][0] === 'global' ? f[1][1] : (callee?.about ?? '?')}`;
    return callee instanceof Ref && callee.about ? callee.about : `a function at step ${step}`;
  }

  // ---- Forward
  // The steps that read each place.
  #readers(key) {
    if (!this.#reads) {
      this.#reads = new Map();
      for (const { n, run, stretches } of [...this.lifted.steps].sort((a, b) => a.n - b.n)) {
        for (const s of stretches) {
          for (const [name] of s.reads) {
            if (!name) continue;
            const place = this.moments.keyOf(name, this.lifted.runs[run]);
            if (!this.#reads.has(place)) this.#reads.set(place, []);
            const list = this.#reads.get(place);
            if (list.at(-1) !== n) list.push(n);
          }
        }
      }
    }
    return this.#reads.get(key) ?? [];
  }
  // { uses, isCut }: what became of the value that a place held when a step began, in the order of the steps. Each use
  // { step, kind, how, ... }: 'made' another value ({ key, f }), 'branch' ({ f, answer }), 'call' ({ name, argument })
  // or 'returned'. What it made is followed too.
  forward(key, step) {
    const found = new Forward();
    const first = this.#before(key, step, 0);
    found.next({ key, from: first ? first.step : -1, part: first?.part ?? 0, isFirst: true });
    for (let n = 0; n < found.places.length && n < MOST; n++) this.#usesOf(found, found.places[n]);
    const uses = [...found.uses.values()].sort((a, b) => a.step - b.step);
    return { uses, isCut: found.places.length > MOST };
  }
  // Everything that read one write of a place, until something else was written there.
  #usesOf(found, { key, from, part, result }) {
    if (result !== undefined) return this.#usesIn(found, from, (input) => input.call === result, part, part);
    const last = this.#gone(key, from);
    const readers = this.#readers(key);
    for (let k = firstAfter(readers, from); k < readers.length && readers[k] <= last; k++) {
      const n = readers[k];
      const parts = this.parts(n) ?? [];
      const own = parts.findIndex((p) => p.effects.some((e) => e.key === key));
      const start = n === from ? part + 1 : 0;
      this.#usesIn(found, n, (input) => input.key === key, start, own < start ? parts.length - 1 : own);
    }
    return undefined;
  }
  // The step that writes to a place next, or the last one of all.
  #gone(key, from) {
    const id = this.states.id(key);
    const last = this.states.length - 1;
    if (from >= last) return last;
    const next = this.states.nextWrite(id, from + 1);
    return next < 0 ? last : next;
  }
  #usesIn(found, step, isIt, start, end) {
    const parts = this.parts(step) ?? [];
    for (let p = start; p <= end && p < parts.length; p++) {
      const { effects, calls, conditions, next, ends } = parts[p];
      const at = this.#at(step, p);
      const how = (f) => {
        const hits = f ? this.inputs(f, at).filter(isIt) : [];
        return hits.length ? (hits.some((h) => h.how === 'value') ? 'value' : 'choice') : null;
      };
      for (const [f, answer] of conditions) if (how(f)) found.use({ step, part: p, kind: 'branch', how: how(f), f, answer, at }); // prettier-ignore
      if (how(next)) found.use({ step, part: p, kind: 'branch', how: how(next), f: next, answer: at.next, at });
      for (const [n, c] of calls.entries()) this.#handed(found, { c, n, step, p, how, at });
      for (const e of effects) {
        if (!how(e.f)) continue;
        found.use({ step, part: p, kind: 'made', how: how(e.f), key: e.key, f: e.f, v: e.v, at });
        found.next({ key: e.key, from: step, part: p });
      }
      if (how(ends?.returns)) this.#returned(found, step, p, how(ends.returns), ends.returns, at);
    }
  }
  #handed(found, { c, n, step, p, how, at }) {
    const list = [...argumentsOf(c.f).entries(), ...(selfOf(c.f) ? [[-1, selfOf(c.f)]] : [])];
    const given = list.filter(([, f]) => how(f));
    if (!given.length) return;
    const inner = (this.started.get(step) ?? []).filter((run) => this.#callOf(step, run)?.[1] === c);
    for (const [argument, f] of given) {
      found.use({ step, part: p, kind: 'call', how: how(f), name: this.nameOf(c, step), argument, f, v: evaluate(f, at), at, isInner: inner.length > 0 }); // prettier-ignore
      for (const run of inner) this.#into(found, run, argument, evaluate(f, at));
    }
    // What a function of the language gives is made of what it was given.
    if (!inner.length && isLanguage(c)) found.next({ key: `result ${n}`, from: step, part: p, result: n });
  }
  // An argument inside the run that the call started.
  #into(found, run, argument, v) {
    const begin = this.states.stepAt(run.from);
    for (const { key, first } of this.states.places) {
      if (first < 0) continue;
      const [, holder] = /^(\d+)\./.exec(key) ?? [];
      const isHere = holder ? Number(holder) > run.newest : key.startsWith(`${run.index}:`);
      if (isHere && this.#argument(run, Number(holder), key, v) === argument) found.next({ key, from: begin - 1, part: 0 }); // prettier-ignore
    }
  }
  // Out of a run into the instruction that called it.
  #returned(found, step, part, how, f, at) {
    const run = this.lifted.runs[at.run];
    found.use({ step, part, kind: 'returned', how, f, v: run.gave, at });
    if (!run.parent) return;
    const { n } = run.parent.step;
    const [p, call] = this.#callOf(n, run) ?? [];
    if (call) found.next({ key: `result ${n}`, from: n, part: p, result: this.parts(n)[p].calls.indexOf(call) });
  }
}

// What a search has found, each thing once.
class Search {
  nodes = [];
  ends = new Map();
  #seen = new Map();
  add(name, node) {
    if (!this.#seen.has(name)) {
      this.#seen.set(name, this.nodes.length);
      this.nodes.push({ ...node, from: [] });
    }
    return { node: this.#seen.get(name) };
  }
  end(about) {
    const name = `${about.kind} ${about.step} ${about.key ?? about.name ?? String(about.v)}`;
    if (!this.ends.has(name)) this.ends.set(name, about);
    return { end: this.ends.get(name) };
  }
}
class Forward {
  places = [];
  uses = new Map();
  #seen = new Set();
  next(place) {
    const name = `${place.from}/${place.part}/${place.key}`;
    if (this.#seen.has(name)) return;
    this.#seen.add(name);
    this.places.push(place);
  }
  use(about) {
    const what = about.key ?? about.name ?? text(about.f);
    this.uses.set(`${about.step}/${about.part}/${about.kind}/${what}/${about.argument}`, about);
  }
}

// ['call', name, self, ...arguments]  ['invoke', function, self, ...arguments]  ['new', class, ...arguments]
const argumentsOf = (f) => f.slice(f[0] === 'new' ? 2 : 3);
const selfOf = (f) => (f[0] === 'new' ? null : f[2]);
const CHANGES = /^(push|pop|shift|unshift|splice|join|apply|call|now)$/;
const isLanguage = ({ f, callee }) => {
  if (f[0] === 'new') return f[1][0] === 'global' && /Array$|^(Map|Set|Object|String|Number)$/.test(f[1][1]);
  if (!(callee instanceof Ref) || callee.what !== 'native') return false;
  return callee.about !== 'now' && (isPureName(callee.about) || CHANGES.test(callee.about));
};
export const isKnown = (v) => v !== OTHER && v !== UNKNOWN && !isCode(v);
// The position of the first number above another one in a sorted list.
function firstAfter(list, n) {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (list[middle] < n) low = middle + 1;
    else high = middle;
  }
  return low;
}
