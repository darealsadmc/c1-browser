// Makes loops of a list of calculations that ran one after the other (src/source-slice.js): what came again and again
// with the same operations stands once in a loop.
//
// The order stays exactly as it was, so a loop does what its lines did. What a loop needs is written into its
// arguments:
//   { c, by }                     a number; `by` maps a loop to how much is added in each of its rounds
//   { t, loop }                   another value in each round: `t` has one argument for each
//   { s, at, back, loop, seeds }  what the line `s` gave: `at` lists [loop, round] for loops that are over, `back`
//   how
//                                 many rounds of `loop` ago, and `seeds` what stands for the rounds before the first
// A loop is { loop: true, count, body }.
const LONGEST = 3000; // Items in one round
const TRIES = 40; // Places where a round could end, for each beginning
const LEAST = 3; // Rounds
const SHIFTS = 40; // Beginnings of a round that are tried
const WEIGHT = 0.4; // What an entry of a table costs, compared with a line

class Mismatch extends Error {
  constructor(round) {
    super('Not the same in every round');
    this.round = round;
  }
}
const signature = (item) =>
  item.loop
    ? `loop ${item.count} { ${item.body.map((b) => (b.sign ??= signature(b))).join('; ')} }`
    : `${item.op} ${item.name ?? ''} ${item.args.length} ${item.effect ? 'effect' : ''} ${item.isSpread ? 'spread' : ''} ${item.op === 'list' ? JSON.stringify([item.first, item.order, item.isList, item.kind, item.entries]) : ''}`;

export function reroll(lines, results = [], limits = []) {
  const work = new Reroll(lines, limits);
  while (work.pass());
  const settle = (item) => {
    if (item.loop) item.body.forEach(settle);
    else item.args = item.args.map((a) => work.now(a));
  };
  work.items.forEach(settle);
  work.items.forEach((item, n) => {
    if (item.loop) item.limit = limitOf(item, limits, timeOf(work.items[n + 1]));
  });
  for (const { line } of limits) settle(line);
  return {
    items: work.items,
    inLoops: lines.length - work.items.filter((i) => !i.loop).length,
    results: results.map((a) => work.now(a)),
  };
}

const timeOf = (item) => (!item ? Infinity : item.loop ? item.times[0] : item.time);
// The condition of the script that was asked once in each round of this loop and ended it: { op, line, first,
// decisions }, with
// what the loop counted in its first round.
function limitOf({ times }, limits, next) {
  const rounds = times.length;
  for (const { op, line, all } of limits) {
    if (all.length <= rounds) continue;
    const first = all.at(-1).count - rounds;
    const isAsked = (n) => {
      const mine = all.filter(({ time }) => time > times[n - 1] && time < (times[n] ?? next));
      return mine.length === 1 && mine[0].count === first + n;
    };
    if (times.every((_, n) => isAsked(n + 1)))
      return { op, line, first, decisions: all.map((a) => a.decision).filter(Boolean) };
  }
  return null;
}

class Reroll {
  #moved = new Map(); // Line or loop -> { to, loop, round }, once it is part of a loop
  constructor(lines, limits) {
    this.items = [...lines];
    this.limits = limits;
  }

  // An argument as it is now, after its line went into a loop.
  now(a) {
    if (a.t) return { ...a, t: a.t.map((x) => this.now(x)) };
    if (!a.s) return a;
    let { s, at = [] } = a;
    const seeds = a.seeds?.map((x) => this.now(x));
    for (let moved = this.#moved.get(s); moved; moved = this.#moved.get(s)) {
      s = moved.to;
      at = [[moved.loop, { c: moved.round }], ...at.map(([loop, n]) => [this.#moved.get(loop)?.to ?? loop, n])];
    }
    return { ...a, s, at, ...(seeds && { seeds }), ...(a.loop && { loop: this.#moved.get(a.loop)?.to ?? a.loop }) };
  }

  pass() {
    const { items } = this;
    const numbers = new Map();
    const signs = Uint32Array.from(items, (item) => {
      const text = (item.sign ??= signature(item));
      if (!numbers.has(text)) numbers.set(text, numbers.size);
      return numbers.get(text);
    });
    const next = new Int32Array(items.length).fill(-1);
    const last = new Map();
    for (let n = items.length - 1; n >= 0; n--) {
      next[n] = last.get(signs[n]) ?? -1;
      last.set(signs[n], n);
    }
    const out = [];
    let found = false;
    for (let at = 0; at < items.length;) {
      const made = this.#loopAt(at, signs, next);
      if (made) {
        found = true;
        for (let n = 0; n < made.skipped; n++) out.push(items[at + n]);
        out.push(made.loop);
        at += made.length;
      } else out.push(items[at++]);
    }
    this.items = out;
    return found;
  }

  // The loop with the shortest round that begins here, if there is one.
  #loopAt(at, signs, next) {
    let tries = 0;
    for (let q = next[at]; q >= 0 && q - at <= LONGEST && tries < TRIES; q = next[q], tries++) {
      const size = q - at;
      let same = 0;
      while (q + same < signs.length && signs[at + same] === signs[q + same]) same++;
      let rounds = Math.floor(same / size) + 1;
      if (rounds < LEAST) continue;
      const first = this.#longest(at, size, rounds);
      if (!first) continue;
      // A round can begin at each of its items. The best beginning is the one where the least goes on to the next
      // round,
      // and among those one that ends where the script ended its loop.
      const isLimited = (made, end) => !!limitOf(made.loop, this.limits, timeOf(this.items[end]));
      let best = { made: first, skipped: 0, isLimited: isLimited(first, at + size * first.rounds.length) };
      const all = size * first.rounds.length;
      for (let skipped = 1; skipped < Math.min(size, SHIFTS) && best.made.carried; skipped++) {
        rounds = Math.floor((all - skipped) / size);
        if (rounds < LEAST) break;
        // Where the first round lacked something, the last one can have it.
        const longer = same + size - skipped >= size * (rounds + 1) ? rounds + 1 : rounds;
        const made = this.#longest(at + skipped, size, longer);
        if (!(made?.rounds.length >= rounds) || made.carried > best.made.carried) continue;
        const next = { made, skipped, isLimited: isLimited(made, at + skipped + size * made.rounds.length) };
        if (made.carried < best.made.carried || (next.isLimited && !best.isLimited)) best = next;
      }
      const { made, skipped } = best;
      return { loop: this.#take(made), skipped, length: skipped + size * made.rounds.length };
    }
    return null;
  }
  // The most rounds that fit into one loop, not more than `rounds`.
  #longest(at, size, rounds) {
    while (rounds >= LEAST) {
      try {
        return new Merge(
          this,
          Array.from({ length: rounds }, (_, r) => this.items.slice(at + r * size, at + (r + 1) * size)),
        );
      } catch (e) {
        if (!(e instanceof Mismatch)) throw e;
        rounds = Math.min(rounds - 1, e.round);
      }
    }
    return null;
  }
  #take(made) {
    for (const [part, { to, round }] of made.parts) this.#moved.set(part, { to, loop: made.loop, round });
    return made.loop;
  }
}

// One loop from the items of its rounds.
class Merge {
  parts = new Map(); // Line or loop of a round -> { to: its counterpart, round }
  #entries = 0; // In tables
  #before = new Map(); // Line -> what it stands for in the rounds before the first

  constructor(all, rounds) {
    Object.assign(this, { all, rounds });
    this.loop = { loop: true, count: rounds.length, body: [], times: rounds.map(([first]) => timeOf(first)) };
    this.loop.body = rounds[0].map((_, n) => this.#frame(rounds.map((r) => r[n])));
    rounds[0].forEach((_, n) => this.#fill(this.loop.body[n], rounds.map((r) => r[n]))); // prettier-ignore
    const saved = rounds[0].length * (rounds.length - 1);
    if (saved <= this.#entries * WEIGHT + 1) throw new Mismatch(0);
  }
  // Items without their arguments, so that arguments can point to them.
  #frame(items) {
    const [first] = items;
    const to = first.loop
      ? {
          loop: true,
          count: first.count,
          sign: first.sign,
          body: first.body.map((_, n) => this.#frame(items.map((i) => i.body[n]))),
        }
      : { ...first, args: [] };
    items.forEach((item, round) => this.parts.set(item, { to, round }));
    return to;
  }
  #fill(to, items) {
    if (to.loop)
      to.body.forEach((b, n) => this.#fill(b, items.map((i) => i.body[n]))); // prettier-ignore
    else to.args = items[0].args.map((_, n) => this.#join(items.map((i) => this.all.now(i.args[n]))));
  }

  // One argument for all rounds.
  #join(list) {
    if (list.every((a) => 'c' in a)) return this.#constants(list);
    if (list.every((a) => a.t)) return this.#tables(list);
    if (list.every((a) => a.back)) return this.#carried(list);
    const inside = list.map((a) => (a.s ? this.parts.get(a.s) : undefined));
    const first = inside.findIndex(Boolean);
    if (first < 0) return this.#outside(list);
    const { to, round } = inside[first];
    const back = first - round;
    if (first > back) throw new Mismatch(first);
    const steady = list.slice(back);
    steady.forEach((a, n) => {
      const mine = inside[n + back];
      if (mine?.to !== to || n !== mine.round || a.back) throw new Mismatch(n + back);
    });
    const at = this.#places(steady, back);
    if (!back) return { s: to, at };
    const seeds = list.slice(0, back);
    this.#remember(to, at, seeds, back);
    return { s: to, at, back, loop: this.loop, seeds };
  }
  // A value of an earlier round has one meaning before the first round, whoever asks.
  #remember(to, at, seeds, back) {
    const name = at.map(([, n]) => n.c).join();
    if (!this.#before.has(to)) this.#before.set(to, new Map());
    const known = this.#before.get(to);
    seeds.forEach((seed, n) => {
      const key = `${name} ${n - back}`;
      if (!known.has(key)) known.set(key, seed);
      else if (!equal(known.get(key), seed)) throw new Mismatch(0);
    });
  }
  // How many values go from one round to the next.
  get carried() {
    return [...this.#before.values()].reduce((sum, known) => sum + known.size, 0);
  }
  #here = (loop) => this.parts.get(loop)?.to ?? loop;
  #places(list, from = 0) {
    const [{ at }] = list;
    list.forEach((a, n) => {
      if (a.at.length !== at.length) throw new Mismatch(n + from);
    });
    return at.map(([loop], k) => {
      const mine = this.#here(loop);
      list.forEach((a, n) => {
        if (this.#here(a.at[k][0]) !== mine) throw new Mismatch(n + from);
      });
      // Rounds are counted from the first that has a place here.
      const index = this.#constants(list.map((a) => a.at[k][1]), from); // prettier-ignore
      if (index.t) throw new Mismatch(1);
      return [mine, index];
    });
  }
  #constants(list, from = 0) {
    const step = (a) => [...(a.by ?? [])].map(([loop, n]) => [this.#here(loop), n]);
    const by = new Map(step(list[0]));
    list.forEach((a, n) => {
      const mine = step(a);
      if (mine.length !== by.size || mine.some(([loop, k]) => by.get(loop) !== k)) throw new Mismatch(n + from);
    });
    const { c } = list[0];
    const more = by.size ? { by } : {};
    if (list.every((a) => Object.is(a.c, c))) return { c, ...more };
    const each = list[1].c - c;
    const isEven = Number.isSafeInteger(each) && list.every((a, n) => Object.is(a.c, c + n * each));
    if (isEven) return { c: c - from * each, by: new Map([[this.loop, each], ...by]) };
    if (by.size || from) throw new Mismatch(1);
    this.#entries += list.length;
    return { t: list, loop: this.loop };
  }
  #tables(list) {
    const [{ t, loop }] = list;
    const mine = this.#here(loop);
    list.forEach((a, n) => {
      if (this.#here(a.loop) !== mine || !(a.t.length === t.length && a.t.every((x, k) => equal(x, t[k]))))
        throw new Mismatch(n);
    });
    return { t, loop: mine };
  }
  // A value that goes from round to round of a loop inside this one.
  #carried(list) {
    const [{ s, back, loop, seeds }] = list;
    const same = (a) => this.#here(a.loop) === this.#here(loop) && this.parts.get(a.s)?.to === this.parts.get(s)?.to;
    list.forEach((a, n) => {
      if (a.back !== back || !same(a)) throw new Mismatch(n);
    });
    // One that belongs to a loop outside of this one stays what it is only if it is the same in every round.
    if (!this.parts.has(s)) {
      if (list.every((a) => equal(a, list[0]))) return list[0];
      throw new Mismatch(1);
    }
    const at = this.#places(list);
    return {
      s: this.#here(s),
      at,
      back,
      loop: this.#here(loop),
      seeds: seeds.map((_, k) => this.#join(list.map((a) => a.seeds[k]))),
    };
  }
  #outside(list) {
    const [first] = list;
    if (list.every((a) => equal(a, first))) return first;
    if (list.every((a) => a.s && a.s === first.s && !a.back && !first.back)) {
      try {
        return { s: first.s, at: this.#places(list) };
      } catch (e) {
        if (!(e instanceof Mismatch)) throw e;
      }
    }
    list.forEach((a, n) => {
      if (a.back || a.t || a.by) throw new Mismatch(n);
    });
    this.#entries += list.length;
    return { t: list, loop: this.loop };
  }
}

export function equal(a, b) {
  if (a === b) return true;
  if ('c' in a || 'c' in b) return 'c' in a && 'c' in b && Object.is(a.c, b.c) && equalSteps(a.by, b.by);
  if (a.t || b.t)
    return !!a.t && !!b.t && a.loop === b.loop && a.t.length === b.t.length && a.t.every((x, n) => equal(x, b.t[n]));
  const places = (p, q) => p.length === q.length && p.every(([loop, n], k) => loop === q[k][0] && equal(n, q[k][1]));
  return (
    a.s === b.s &&
    a.back === b.back &&
    a.loop === b.loop &&
    places(a.at ?? [], b.at ?? []) &&
    (a.seeds ?? []).every((x, n) => equal(x, b.seeds[n]))
  );
}
const equalSteps = (a, b) =>
  (a?.size ?? 0) === (b?.size ?? 0) && [...(a ?? [])].every(([loop, n]) => b.get(loop) === n);
