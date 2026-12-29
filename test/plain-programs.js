// Random programs of everything else that the clean-up works on: objects and lists that hold constants and small
// functions, functions that nobody calls, parameters that no call gives, assignments inside of conditions, `var`
// without a value, getters, shuffled blocks, loops with labels, functions that keep a variable of a loop, and code
// that never runs. The same seed gives the same program. A second script calls what the first one declares.
import { Random } from './flat-programs.js';

const TEXTS = ['ab', 'x', '', '7', 'on', 'length'];
const OPERATORS = ['+', '-', '*', '^', '&', '|', '%', '<', '===', '&&', '||'];

class Program {
  #names = 0;
  constructor(random) {
    this.r = random;
    this.top = []; // What is declared outside: { name, kind, keys? }
  }
  // A new name now and then, otherwise one that stands for something else in another function already.
  fresh(kind = 'v') {
    return this.r.chance(80) ? `${kind}${this.#names++}` : `_0x${(this.#names++ + 0x1a00).toString(16)}`;
  }
  literal() {
    const { r } = this;
    return r.of([
      () => String(r.below(12)),
      () => `0x${(r.below(300) + 10).toString(16)}`,
      () => `'${r.of(TEXTS)}'`,
      () => r.of(['true', 'null', 'undefined', 'void 0', '!0', '!1', '-0', '-1', '!![]', 'NaN', '1 / 0', '-1 / 0']),
      () => `'\\x61\\u0062'`,
    ])();
  }
  known() {
    const { r } = this;
    return r.chance(50) ? this.literal() : `(${this.literal()} ${r.of(OPERATORS)} ${this.literal()})`;
  }
  known1() {
    return `(${this.known()})`;
  }
  // `names`: the variables that can be read and written here.
  value(names, depth = 2) {
    const { r } = this;
    const v = () => this.value(names, depth - 1);
    if (!depth || r.chance(20)) return r.chance(60) && names.length ? r.of(names) : this.known1();
    return r.of([
      () => `(${v()} ${r.of(OPERATORS)} ${v()})`,
      () => `(${v()} ? ${v()} : ${v()})`,
      () => `(${this.known1()} ? ${v()} : ${v()})`,
      () => this.part(names, depth - 1),
      () => this.part(names, depth - 1),
      () => this.call(names, depth - 1),
      () => (names.length ? `(${r.of(names)} = ${v()})` : v()),
      () => `(${v()}, ${v()})`,
      () => `typeof ${names.length ? r.of(names) : 'nobody'}`,
      () => `[${v()}, ${v()}][${r.below(3)}]`,
      () => `String(${v()}).length`,
      () => `say(${v()})`,
    ])();
  }
  // Something out of an object or a list of the top.
  part(names, depth) {
    const { r } = this;
    const all = this.top.filter((x) => x.keys);
    if (!all.length) return this.known1();
    const { name, kind, keys } = r.of(all);
    const key = r.of(keys);
    if (kind === 'list') return `${name}[${r.chance(70) ? key.name : `(${key.name} + 0)`}]`;
    const at = r.chance(60) ? `${name}['${key.name}']` : `${name}.${key.name}`;
    return key.params === undefined ? at : `${at}(${this.given(names, key.params, depth)})`;
  }
  given(names, count, depth) {
    const { r } = this;
    const n = r.chance(85) ? count : r.below(4);
    return Array.from({ length: n }, () => this.value(names, depth)).join(', ');
  }
  call(names, depth) {
    const all = this.top.filter((x) => x.kind === 'function' && x.isCalled);
    if (!all.length) return this.known1();
    const { name, params } = this.r.of(all);
    return `${name}(${this.given(names, params, depth)})`;
  }
  test(names) {
    const { r } = this;
    return r.of([
      () => this.value(names, 1),
      () => this.known1(),
      () => `!${this.known1()}`,
      () => (names.length ? `(${r.of(names)} = ${this.value(names, 1)}) == ${this.literal()}` : this.known1()),
      () => `${this.value(names, 1)} && ${this.value(names, 1)}`,
    ])();
  }

  // ---- Statements. `loop`: { depth, label } of the loop around

  block(names, depth, loop) {
    const count = 1 + this.r.below(3);
    return Array.from({ length: count }, () => this.statement(names, depth, loop)).join('\n');
  }
  statement(names, depth, loop = null) {
    const { r } = this;
    const inner = () => this.block(names, depth - 1, loop);
    const simple = [
      () => (names.length ? `${r.of(names)} = ${this.value(names)};` : `say(${this.value(names)});`),
      () => (names.length ? `${r.of(names)} ${r.of(['+=', '^=', '-='])} ${this.value(names, 1)};` : ';'),
      () => `say(${this.value(names, 1)});`,
      () => `${this.value(names, 1)}, say(${this.value(names, 1)}), ${this.value(names, 1)};`,
      () => `${this.test(names)} && say(${this.value(names, 1)});`,
      () => `${this.test(names)} || say(${this.value(names, 1)});`,
      () => `${this.test(names)} ? say(${this.value(names, 1)}) : say(${this.value(names, 1)});`,
      () => `${this.known1()};`,
      () => this.late(names),
      () => this.getters(names),
    ];
    if (loop)
      simple.push(() => `if (${this.test(names)}) ${r.of(['break', 'continue'])}${r.chance(40) ? ` ${loop}` : ''};`);
    if (!depth || r.chance(50)) return r.of(simple)();
    return r.of([
      () => `if (${this.test(names)}) { ${inner()} } else { ${inner()} }`,
      () => `if (${this.test(names)}) { ${inner()} }`,
      () => `if (${this.known1()}) { ${inner()} } else { var ${this.fresh()} = 1; ${inner()} }`,
      () => `try { ${inner()} } catch (e) { say(e.name); } finally { ${inner()} }`,
      () => this.loop(names, depth),
      () => this.loop(names, depth),
      () => this.ordered(names, depth),
      () => `{ ${inner()} }`,
      () => `switch (${this.value(names, 1)}) { case ${this.literal()}: ${inner()} case 7: ${inner()} break; default: ${inner()} }`, // prettier-ignore
    ])();
  }
  // A variable that gets its value after its declaration, or asks whether it has one.
  late(names) {
    const name = this.fresh();
    const value = this.value(names, 1);
    names.push(name);
    return this.r.of([
      () => `var ${name}; ${name} = ${value};`,
      () => `var ${name}; if (!${name}) { ${name} = ${value}; }`,
      () => `var ${name}, ${name}b = ${value}; ${name} = ${name}b;`,
      () => `var ${name};`,
      () => `var ${name} = ${value}; var ${name};`,
    ])();
  }
  getters(names) {
    const { r } = this;
    const uses = Array.from({ length: 1 + r.below(3) }, () =>
      r.of(["say(g['a']);", 'say(g.a);', 'say(g.b.length);', 'g.a = 3;', 'say(typeof g.a);', 'say([g.a, g.b][1]);']),
    );
    return `(function (g) { ${uses.join(' ')} })({ get a() { return ${r.of(['page', 'other'])}; }, get b() { return other; } }); say(${this.value(names, 1)});`; // prettier-ignore
  }
  loop(names, depth) {
    const { r } = this;
    const [i, label, list] = [this.fresh('i'), this.fresh('l'), this.fresh('w')];
    const times = 1 + r.below(4);
    const body = this.block([...names], depth - 1, label);
    return r.of([
      () => `${label}: for (var ${i} = 0; ${i} < ${times}; ${i}++) { ${body} }`,
      () => `${label}: for (let ${i} = 0; ${i} < ${times}; ${i}++) { say(${i}); ${body} }`,
      () => `var ${i} = 0; ${label}: while (${i}++ < ${times}) { ${body} }`,
      () => `var ${i} = 0; ${label}: do { ${body} } while (${i}++ < ${times});`,
      () => `var ${list} = []; for (${r.of(['let', 'var'])} ${i} = 0; ${i} < ${times}; ${i}++) { ${list}.push(function () { return ${i}; }); } say(${list}.map(function (f) { return f(); }).join());`, // prettier-ignore
      () => `${label}: for (var ${i} in { a: 1, b: 2 }) { say(${i}); ${body} }`,
      () => `${label}: for (const ${i} of [1, 'z']) { say(${i}); ${body} }`,
    ])();
  }
  // Blocks that a text such as "2|0|1" puts in order.
  ordered(names, depth) {
    const { r } = this;
    const [o, i] = [this.fresh('o'), this.fresh('i')];
    const count = 2 + r.below(3);
    const order = r.shuffled(Array.from({ length: count }, (_, n) => n));
    const cases = Array.from({ length: count }, (_, n) => `case '${n}': ${this.block([...names], Math.min(depth - 1, 1))} continue;`); // prettier-ignore
    return `var ${o} = '${order.join('|')}'.split('|'), ${i} = 0; while (true) { switch (${o}[${i}++]) { ${cases.join(' ')} } break; }`;
  }

  // ---- What stands at the top

  table() {
    const { r } = this;
    const name = this.fresh('t');
    if (r.chance(40)) {
      const values = Array.from({ length: 2 + r.below(4) }, () => this.literal());
      this.top.push({ name, kind: 'list', keys: values.map((_, n) => ({ name: String(n) })) });
      return `${r.of(['var', 'const', 'let'])} ${name} = [${values.join(', ')}];`;
    }
    const keys = [];
    const entries = Array.from({ length: 2 + r.below(4) }, (_, n) => {
      const key = `k${n}`;
      if (r.chance(50)) {
        keys.push({ name: key });
        return `${r.of([key, `'${key}'`])}: ${this.literal()}`;
      }
      const [text, params] = r.of([
        [`function (a, b) { return a ${r.of(OPERATORS)} b; }`, 2],
        ['function (f, a) { return typeof f === "function" ? f(a) : a; }', 2],
        ['function (a) { return say(a); }', 1],
        ['function (a, b, c) { return a; }', 3],
        ['function () { return arguments.length; }', 2],
        ['function (a, b) { return a - b; }', 2],
      ]);
      keys.push({ name: key, params });
      return `${key}: ${text}`;
    });
    this.top.push({ name, kind: 'object', keys });
    const change = r.chance(20) ? ` ${name}.k0 = ${this.literal()};` : '';
    return `${r.of(['var', 'const'])} ${name} = { ${entries.join(', ')} };${change}`;
  }
  makes(isCalled) {
    const { r } = this;
    const name = this.fresh('f');
    const params = Array.from({ length: r.below(4) }, () => this.fresh('p'));
    const names = [...params];
    const unused = r.chance(40) ? `function ${this.fresh('u')}(q) { return q + ${this.literal()}; }` : '';
    const dead = r.chance(30) ? ` ${this.statement([...names], 0)} var ${this.fresh()};` : '';
    const body = this.block(names, 2);
    const text = `function ${name}(${params.join(', ')}) { ${unused} ${body} return ${this.value(names)};${dead} }`;
    this.top.push({ name, kind: 'function', params: params.length, isCalled });
    return text;
  }
}

/** { first, second, names }: two scripts of one page, and what the first one declares at its top. */
export function plainProgram(seed) {
  const r = new Random(seed);
  const p = new Program(r);
  const parts = [p.table(), p.table()];
  for (let n = 1 + r.below(3); n > 0; n--) parts.push(p.makes(r.chance(75)));
  const names = [];
  for (let n = 1 + r.below(4); n > 0; n--) parts.push(p.statement(names, 2));
  const calls = p.top.filter((x) => x.kind === 'function' && x.isCalled);
  for (const { name, params } of calls)
    for (const given of ['1, 2, 3', "'q', 0", ''])
      parts.push(`try { say(${name}(${given.split(', ').slice(0, params).join(', ')})); } catch (e) { say(e.name); }`);
  const known = [...p.top.map((x) => x.name), ...names];
  const others = p.top.filter((x) => x.kind === 'function').map((x) => `try { say(${x.name}(4, 5, 6, 7)); } catch (e) { say(e.name); }`); // prettier-ignore
  return { first: parts.join('\n'), second: others.join('\n'), names: known };
}
