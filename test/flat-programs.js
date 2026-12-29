// Random programs whose loops and branches were flattened: blocks in a switch in any order, and a state that says which
// one is next. The state is kept and changed in all the ways that are known from obfuscators. The same seed gives the
// same program. Every program ends: its loops count.
const WORDS = ['ab', 'x', '', '7', 'on'];

export class Random {
  constructor(seed) {
    this.now = (seed * 2654435761) >>> 0;
  }
  below(n) {
    this.now = (this.now + 0x6d2b79f5) >>> 0;
    let t = this.now;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  }
  of(list) {
    return list[this.below(list.length)];
  }
  chance(percent) {
    return this.below(100) < percent;
  }
  shuffled(list) {
    const out = [...list];
    for (let n = out.length - 1; n > 0; n--) {
      const m = this.below(n + 1);
      [out[n], out[m]] = [out[m], out[n]];
    }
    return out;
  }
}

// What the blocks calculate. `log` keeps the order in which things happen.
class Body {
  constructor(random) {
    this.r = random;
  }
  name() {
    return this.r.of(['a', 'b', 'c', 'x']);
  }
  known() {
    const { r } = this;
    const n = () => r.below(9);
    return r.of([
      () => `${n()} < ${n()}`,
      () => `!${r.of(['0', '1', '""', '[]'])}`,
      () => `${n()} + ${n()} * ${n()}`,
      () => `${n()} === ${n()}`,
      () => `(${n()} > ${n()} ? ${n()} : '${r.of(WORDS)}')`,
      () => `-${n()}`,
      () => `'${r.of(WORDS)}'`,
      () => `0x${(n() + 10).toString(16)}`,
    ])();
  }
  value(depth = 2) {
    const { r } = this;
    if (!depth || r.chance(25)) return r.chance(55) ? this.name() : `(${this.known()})`;
    const v = () => this.value(depth - 1);
    return r.of([
      () => `(${v()} ${r.of(['+', '-', '*', '^', '&', '|', '%', '>>>'])} ${v()})`,
      () => `(${this.test()} ? ${v()} : ${v()})`,
      () => `(${this.test()} && ${v()} || ${v()})`,
      () => `f(${v()})`,
      () => `(${this.name()} = ${v()}, ${v()})`,
      () => `[${v()}, ${v()}][${r.below(3)}]`,
      () => `String(${v()}).length`,
      () => `(${this.known()})`,
    ])();
  }
  test() {
    const { r } = this;
    if (r.chance(15)) return `(${this.known()})`;
    return `${this.name()} ${r.of(['<', '>', '==', '!==', '<=', '==='])} ${r.of([this.name(), String(r.below(20))])}`;
  }
  /** A condition between two blocks: a third of them also do something. */
  asking() {
    const { r } = this;
    if (r.chance(67)) return this.test();
    return r.of([
      () => `f(${this.name()})`,
      () => `${this.name()}++`,
      () => `(${this.name()} = ${this.value(1)})`,
      () => `(${this.test()} && f(${this.name()}))`,
      () => `!f(${this.name()})`,
    ])();
  }
  statement() {
    const { r } = this;
    const name = this.name();
    return r.of([
      () => `${name} = ${this.value()};`,
      () => `${name} = ${this.value()};`,
      () => `${name} = ${this.known()};`,
      () => `${name} ${r.of(['+=', '^=', '-='])} ${this.value(1)};`,
      () => `log.push(${this.value(1)});`,
      () => `f(${this.value(1)});`,
      () => `if (${this.test()}) { ${name} = ${this.value(1)}; }`,
      () => `if (${this.test()}) ${name} = ${this.value(1)}; else log.push(${this.value(1)});`,
      () => `for (var k${r.below(3)} = 0; k0 < 0;) {}`.replace(/k\d/, 'k0'),
      () => `${this.test()} && (${name} = ${this.value(1)});`,
      () => `try { g(${name}); } catch (e) { log.push(e.message); }`,
      () => `log.push((function (y) { return y + ${name}; })(${this.value(1)}));`,
    ])();
  }
  /** Statements that end the program. */
  end() {
    const { r } = this;
    return r.of([
      () => `return ${this.value()};`,
      () => `return ${this.known()};`,
      () => `return ${this.name()};`,
      () => `return log.push(${this.value(1)}), ${this.value(1)};`,
      () => `throw new Error('end ' + ${this.name()});`,
      () => `throw ${this.value(1)};`,
      () => `return g(${this.name()});`,
    ])();
  }
}

// Blocks: { body, end } or { body, next } or { body, test, yes, no }. Loops go round a number of times.
function blocksOf(r, body) {
  const blocks = [];
  let counters = 0;
  const add = (block) => blocks.push(block) - 1;
  const some = () => Array.from({ length: r.below(4) }, () => body.statement());
  // Gives the number of the first block of a part that goes on at `after`.
  const part = (depth, after) => {
    const kind = depth ? r.below(5) : 0;
    if (kind <= 1) return add({ body: some(), next: after });
    if (kind === 2) {
      // Both ways can do the same: one goes to the next block over an empty one.
      const yes = r.chance(20) ? add({ body: [], next: after }) : part(depth - 1, after);
      const no = r.chance(60) ? part(depth - 1, after) : after;
      return add({ body: some(), test: body.asking(), yes, no });
    }
    if (kind === 3) {
      const counter = `i${counters++}`;
      const head = add({ body: [], test: `${counter}++ < ${1 + r.below(4)}`, no: after });
      blocks[head].yes = part(depth - 1, r.chance(15) ? after : head);
      return add({ body: [...some(), `${counter} = 0;`], next: head });
    }
    return part(depth - 1, part(depth - 1, after));
  };
  const last = add({ body: some(), end: body.end() });
  let entry = last;
  for (let n = 1 + r.below(3); n > 0; n--) entry = part(2, entry);
  if (r.chance(20))
    entry = add({ body: some(), test: body.test(), yes: entry, no: add({ body: [], end: body.end() }) });
  return { blocks, entry, counters };
}

// How the state is kept: what is declared for it, how it is read, what sets it to a value, and what has to be in the
// function that the loop stands in.
const KEPT = {
  number: { declare: (first) => `s = ${first}`, read: 's' },
  text: { declare: (first) => `s = '${first}'`, read: 's', key: (n) => `'${n}'` },
  list: { declare: (first) => `s = [${first}]`, read: 's[0]' },
  object: { declare: (first) => `s = { n: ${first} }`, read: 's.n' },
  two: { declare: (first) => `s = ${first - 40}, t = 40`, read: 's', shown: 's + t', shift: -40 },
  param: { given: (first) => first, read: 's' },
};
const LOOPS = {
  'while (true)': (state, inner) => `while (true) { ${inner} }`,
  'for (;;)': (state, inner) => `for (;;) { ${inner} }`,
  'while (s !== end)': (state, inner, end) => `while (${state} !== ${end}) { ${inner} }`,
  'do while': (state, inner, end) => `do { ${inner} } while (${state} !== ${end});`,
};

// As js-confuser keeps it: a list of numbers whose sum says which block is next. Most of the numbers never change and
// hide what is added to the others. One function holds the blocks of several, and begins where its list says.
class Sums {
  constructor(r, count) {
    const length = 8 + r.below(5);
    this.r = r;
    this.first = Array.from({ length }, () => r.below(1000) - 500);
    this.moving = r.shuffled(this.first.map((_, n) => n)).slice(0, 3);
    this.still = this.first.map((_, n) => n).filter((n) => !this.moving.includes(n));
    const wanted = r.shuffled(Array.from({ length: count }, (_, n) => 100 + n * 7));
    this.lists = wanted.map((sum) => {
      const list = [...this.first];
      const [a, b, c] = this.moving;
      list[a] = r.below(900) - 450;
      list[b] = r.below(900) - 450;
      list[c] += sum - list.reduce((x, y) => x + y, 0);
      return list;
    });
  }
  sumOf(n) {
    return this.lists[n].reduce((x, y) => x + y, 0);
  }
  // A number as it stands in the code: itself, or with one of the list that never changes.
  hidden(value) {
    const { r } = this;
    if (r.chance(50)) return String(value);
    const n = r.of(this.still);
    return `s[${n}] - ${this.first[n] - value}`.replace('- -', '+ ');
  }
  set(to, from) {
    const [a, b] = [this.lists[from], this.lists[to]];
    return this.moving.map((n) => `s[${n}] += ${this.hidden(b[n] - a[n])}`).join(', ');
  }
  // `[...part(0, 3), 512, ...part(4, 9)]`
  written(n) {
    const out = [];
    let from = 0;
    this.lists[n].forEach((x, at) => {
      if (x === this.first[at]) return;
      if (at > from) out.push(`...part(${from}, ${at})`);
      out.push(x);
      from = at + 1;
    });
    if (from < this.first.length) out.push(`...part(${from}, ${this.first.length})`);
    return `[${out.join(', ')}]`;
  }
}
/** The same programs with such a state. Two of the blocks are beginnings. */
export function sumProgram(seed) {
  const r = new Random(seed);
  const body = new Body(r);
  const { blocks, entry, counters } = blocksOf(r, body);
  const sums = new Sums(r, blocks.length);
  const goOn = ({ body: list, next, test, yes, no, end }, from) => {
    if (end) return [...list, end];
    if (next !== undefined) return [...list, `${sums.set(next, from)};`, 'break;'];
    return [...list, `if (${test}) { ${sums.set(yes, from)}; break; }`, `${sums.set(no, from)};`, 'break;'];
  };
  const cases = r.shuffled(blocks.map((b, n) => `case ${sums.hidden(sums.sumOf(n))}: ${goOn(b, n).join(' ')}`));
  const others = blocks.map((_, n) => n).filter((n) => n !== entry && blocks[n].end);
  const own = ['a = 1', "b = 'b'", 'c', ...Array.from({ length: counters }, (_, n) => `i${n}`)];
  const second = others.length && r.chance(50) ? ` + '/' + main(${sums.written(r.of(others))}, 3)` : '';
  const source = `var shared = [${sums.first.join(', ')}];
function part(from, to) { return shared.slice(from, to); }
function sum(list) { for (var all = 0, n = 0; n < list['length']; n++) all += list[n]; return all; }
var log = [];
function f(y) { log.push('f' + y); return y === undefined ? 0 : y + 1; }
function g(y) { if (y > 4) { throw new Error('g ' + y); } return y; }
function program(x) {
  function main(s, x) {
    var ${own.join(', ')};
    while (sum(s) !== 9000) { switch (sum(s)) { ${cases.join('\n')} } }
  }
  return main(${sums.written(entry)}, x)${second};
}
${runs('')}`;
  return { source, kind: `sum, ${second ? 'two beginnings' : 'one beginning'}` };
}

const runs = (more) => `var made = [];
for (var n = 0; n < 6; n++) {
  log = [];
  try { made.push('gives ' + program([0, 1, 5, 12, 'q', undefined][n]${more})); }
  catch (e) { made.push('throws ' + (e && e.name) + ' ' + (e && e.message) + ' ' + e); }
  made.push(log.join());
}
made.join('\\n');`;

/** { source, kind }: a script whose last value is what the program gives, as a text. */
export function flatProgram(seed) {
  const r = new Random(seed);
  const body = new Body(r);
  const { blocks, entry, counters } = blocksOf(r, body);
  const kind = r.of(Object.keys(KEPT));
  const loop = r.of(Object.keys(LOOPS));
  const { declare, given, read, key = String, shown = read, shift = 0 } = KEPT[kind];
  const numbers = r.shuffled(Array.from({ length: blocks.length + 1 }, (_, n) => 100 + n * 7));
  const stateOf = (n) => key(numbers[n] + shift);
  const isNumber = kind !== 'text';
  const set = (n, from) => {
    if (isNumber && r.chance(25)) return `${read} += ${numbers[n] - numbers[from]}`;
    return `${read} = ${stateOf(n)}`;
  };
  // The next state behind the body, or inside of its last assignment.
  const goOn = ({ body: list, next, test, yes, no, end }, from) => {
    if (end) return [...list, end];
    if (next !== undefined) {
      const last = /^(\w) = (.*);$/.exec(list.at(-1) ?? '');
      if (last && r.chance(35))
        return [...list.slice(0, -1), `${last[1]} = (${set(next, from)}, ${last[2]});`, 'break;'];
      return [...list, `${set(next, from)};`, 'break;'];
    }
    return [
      ...list,
      ...r.of([
        () => [`${read} = ${test} ? ${stateOf(yes)} : ${stateOf(no)};`, 'break;'],
        () => [`if (${test}) { ${set(yes, from)}; } else { ${set(no, from)}; }`, 'break;'],
        () => [`if (${test}) { ${read} = ${stateOf(yes)}; break; }`, `${read} = ${stateOf(no)};`, 'break;'],
        () => [`${read} = [${stateOf(no)}, ${stateOf(yes)}][+!!(${test})];`, 'break;'],
      ])(),
    ];
  };
  const cases = r.shuffled(blocks.map((block, n) => `case ${key(numbers[n])}: ${goOn(block, n).join(' ')}`));
  if (r.chance(40)) cases.push(`case ${key(9000)}: a = 'never'; ${read} = ${stateOf(entry)}; break;`);
  const first = numbers[entry];
  const own = ['a = 1', "b = 'b'", 'c', ...Array.from({ length: counters }, (_, n) => `i${n}`)];
  if (declare) own.push(declare(first));
  const inner = `switch (${shown}) { ${cases.join('\n')} }`;
  const source = `var log = [];
function f(y) { log.push('f' + y); return y === undefined ? 0 : y + 1; }
function g(y) { if (y > 4) { throw new Error('g ' + y); } return y; }
function program(x${given ? ', s' : ''}) {
  var ${own.join(', ')};
  ${LOOPS[loop](shown, inner, key(8000))}
}
${runs(given ? `, ${given(first)}` : '')}`;
  return { source, kind: `${kind}, ${loop}` };
}
