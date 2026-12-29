// Turns a function of plain JavaScript into the program of a VM, so that a test can take any code and has the answer.
//
// The interpreter is written in the same small part of JavaScript that the compiler takes. So it can be compiled once
// more, which gives a VM inside a VM. Options:
//   seed      shuffles the opcodes and the order of the handlers
//   merged    operations share an opcode, and an operand picks one; the most common pair becomes one instruction
//   junk      calculations that lead nowhere, in the handlers and in the program, and conditions that always hold
//   inText    the program is a text and its constants are in a list of their own
//   nested    how many more VMs are around it
import { parse } from 'acorn';

const BINARY = ['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', '>>>', '<', '>', '<=', '>=', '===', '!=='];

const random = (seed) => {
  let x = (seed * 2654435761) >>> 0 || 1;
  return (n) => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) % n;
  };
};
function shuffled(list, pick) {
  const out = [...list];
  for (let n = out.length - 1; n > 0; n--) {
    const other = pick(n + 1);
    [out[n], out[other]] = [out[other], out[n]];
  }
  return out;
}

// One function to a list of [name, ...operands]. A place in the program is { to: name }, and { label } marks one.
class Compiler {
  code = [];
  names = new Map();
  free = []; // Names it uses and does not declare, which it is given behind its arguments
  #next = 0;
  #labels = 0;
  #loops = [];
  constructor(source) {
    const [fn] = parse(source, { ecmaVersion: 'latest' }).body;
    this.params = fn.params.map((p) => p.name);
    for (const name of this.params) this.#name(name);
    const declared = new Set(this.params);
    const visit = (node, key, parent) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return void node.forEach((n) => visit(n));
      if (node.type === 'VariableDeclarator') declared.add(node.id.name);
      const isName = node.type === 'Identifier' && node !== fn.id && !(key === 'property' && !parent.computed);
      if (isName && node.name !== 'undefined') this.free.push(node.name);
      for (const [k, v] of Object.entries(node)) visit(v, k, node);
    };
    visit(fn);
    this.free = [...new Set(this.free)].filter((name) => !declared.has(name));
    for (const name of this.free) this.#name(name);
    this.#statement(fn.body);
    this.#op('RET', this.#value(undefined));
  }
  #name(name) {
    this.names.set(name, this.#next);
    return this.#next++;
  }
  #temp = () => this.#next++;
  #label = () => ({ to: this.#labels++ });
  #op(...parts) {
    this.code.push(parts);
  }
  #here(label) {
    this.code.push({ label: label.to });
  }
  #value(v, to = this.#temp()) {
    this.#op('NUM', to, { value: v });
    return to;
  }
  #statement(s) {
    switch (s.type) {
      case 'BlockStatement':
        return s.body.forEach((x) => this.#statement(x));
      case 'VariableDeclaration':
        return s.declarations.forEach(({ id, init }) => {
          if (init) this.#expression(init, this.names.get(id.name) ?? this.#name(id.name));
        });
      case 'ExpressionStatement':
        return void this.#expression(s.expression);
      case 'ReturnStatement':
        return this.#op('RET', s.argument ? this.#expression(s.argument) : this.#value(undefined));
      case 'IfStatement': {
        const [no, end] = [this.#label(), this.#label()];
        this.#op('UNLESS', this.#expression(s.test), no);
        this.#statement(s.consequent);
        if (s.alternate) this.#op('JUMP', end);
        this.#here(no);
        if (s.alternate) this.#statement(s.alternate);
        return this.#here(end);
      }
      case 'WhileStatement':
      case 'ForStatement': {
        const [start, step, end] = [this.#label(), this.#label(), this.#label()];
        if (s.init) s.init.type === 'VariableDeclaration' ? this.#statement(s.init) : this.#expression(s.init);
        this.#here(start);
        if (s.test && s.test.value !== true) this.#op('UNLESS', this.#expression(s.test), end);
        this.#loops.push({ step, end });
        this.#statement(s.body);
        this.#loops.pop();
        this.#here(step);
        if (s.update) this.#expression(s.update);
        this.#op('JUMP', start);
        return this.#here(end);
      }
      case 'BreakStatement':
        return this.#op('JUMP', this.#loops.at(-1).end);
      case 'ContinueStatement':
        return this.#op('JUMP', this.#loops.at(-1).step);
      default:
        throw new Error(`Not compiled: ${s.type}`);
    }
  }
  // Gives the register that holds the value, which is `to` if that is given.
  #expression(e, to) {
    const out = () => to ?? this.#temp();
    switch (e.type) {
      case 'Literal':
        return this.#value(e.value, out());
      case 'Identifier': {
        const from = this.names.get(e.name);
        if (from === undefined) return this.#value(undefined, out());
        if (to === undefined) return from;
        this.#op('MOVE', to, from);
        return to;
      }
      case 'UnaryExpression': {
        const [op, left] = { '-': ['-', 0], '~': ['^', -1], '!': ['===', false], '+': ['-', 0] }[e.operator];
        const value = e.operator === '!' ? this.#truth(e.argument) : this.#expression(e.argument);
        const r = out();
        const other = this.#value(left);
        if (e.operator === '+') this.#op('BIN', r, value, other, { op });
        else this.#op('BIN', r, other, value, { op });
        return r;
      }
      case 'BinaryExpression': {
        // What stands on the left keeps its value, whatever the right side does.
        const left = this.#expression(e.left);
        const right = this.#expression(e.right);
        const r = out();
        this.#op('BIN', r, left, right, { op: e.operator });
        return r;
      }
      case 'LogicalExpression':
      case 'ConditionalExpression': {
        const r = out();
        const [no, end] = [this.#label(), this.#label()];
        const test = this.#expression(e.type === 'LogicalExpression' ? e.left : e.test, this.#temp());
        this.#op('UNLESS', test, no);
        const isOr = e.operator === '||';
        if (e.type === 'ConditionalExpression') this.#expression(e.consequent, r);
        else if (isOr) this.#op('MOVE', r, test);
        else this.#expression(e.right, r);
        this.#op('JUMP', end);
        this.#here(no);
        if (e.type === 'ConditionalExpression') this.#expression(e.alternate, r);
        else if (isOr) this.#expression(e.right, r);
        else this.#op('MOVE', r, test);
        this.#here(end);
        return r;
      }
      case 'AssignmentExpression': {
        const value = (r) =>
          e.operator === '='
            ? this.#expression(e.right, r)
            : this.#expression({ type: 'BinaryExpression', operator: e.operator.slice(0, -1), left: e.left, right: e.right }, r); // prettier-ignore
        if (e.left.type === 'Identifier') return value(this.names.get(e.left.name));
        const [object, key] = this.#member(e.left);
        const r = value();
        this.#op('SET', object, key, r);
        return r;
      }
      case 'UpdateExpression':
        return this.#expression({ type: 'AssignmentExpression', operator: `${e.operator[0]}=`, left: e.argument, right: { type: 'Literal', value: 1 } }); // prettier-ignore
      case 'MemberExpression': {
        const [object, key] = this.#member(e);
        const r = out();
        this.#op('GET', r, object, key);
        return r;
      }
      case 'CallExpression': {
        const [object, key] = this.#member(e.callee);
        const args = e.arguments.map((a) => this.#expression(a));
        const r = out();
        this.#op(`CALL${args.length}`, r, object, key, ...args);
        return r;
      }
      case 'ArrayExpression': {
        const r = out();
        this.#op('LIST', r);
        e.elements.forEach((x, n) => this.#op('SET', r, this.#value(n), this.#expression(x)));
        return r;
      }
      default:
        throw new Error(`Not compiled: ${e.type}`);
    }
  }
  #truth(e) {
    return this.#expression({ type: 'ConditionalExpression', test: e, consequent: { type: 'Literal', value: true }, alternate: { type: 'Literal', value: false } }); // prettier-ignore
  }
  #member(e) {
    const object = this.#expression(e.object);
    return [object, e.computed ? this.#expression(e.property) : this.#value(e.property.name)];
  }
}

// What each instruction does, in the part of JavaScript that can be compiled. $1 is its first operand.
const HANDLERS = {
  NUM: [2, 'r[$1] = #2;'], // #2 is a constant that $2 names
  MOVE: [2, 'r[$1] = r[$2];'],
  GET: [3, 'r[$1] = r[$2][r[$3]];'],
  SET: [3, 'r[$1][r[$2]] = r[$3];'],
  LIST: [1, 'r[$1] = [];'],
  CALL0: [3, 'r[$1] = r[$2][r[$3]]();'],
  CALL1: [4, 'r[$1] = r[$2][r[$3]](r[$4]);'],
  CALL2: [5, 'r[$1] = r[$2][r[$3]](r[$4], r[$5]);'],
  CALL4: [7, 'r[$1] = r[$2][r[$3]](r[$4], r[$5], r[$6], r[$7]);'],
  JUMP: [1, null, 'p = $1;'],
  UNLESS: [2, null, 'if (r[$1]) { p = p + 3; } else { p = $2; }'],
  RET: [1, null, 'return r[$1];'],
};
for (const op of BINARY) HANDLERS[`BIN ${op}`] = [3, `r[$1] = r[$2] ${op} r[$3];`];

export function compile(source, { seed = 1, merged = false, junk = false, inText = false, nested = 0 } = {}) {
  const pick = random(seed);
  const compiler = new Compiler(source);
  const { params, free } = compiler;
  let code = compiler.code.map((i) => (i[0] === 'BIN' ? [`BIN ${i.at(-1).op}`, ...i.slice(1, -1)] : i));
  if (junk) code = withJunk(code, pick);
  const handlers = new Map(Object.entries(HANDLERS));
  if (merged) code = merge(code, handlers, pick);

  const used = [...handlers.keys()].filter((name) => code.some((i) => i[0] === name));
  const numbers = shuffled(Array.from({ length: used.length * 2 }, (_, n) => n + 1), pick); // prettier-ignore
  const missing = code.find((i) => i[0] && !handlers.has(i[0]));
  if (missing) throw new Error(`No handler for ${missing[0]}`);
  const opcode = new Map(used.map((name, n) => [name, numbers[n]]));
  const at = new Map();
  let length = 0;
  for (const i of code) {
    if (i.label !== undefined) at.set(i.label, length);
    else length += i.length;
  }
  const constants = [];
  const valueOf = (v) => {
    if (!inText) return v;
    if (!constants.includes(v)) constants.push(v);
    return constants.indexOf(v);
  };
  const program = code.flatMap((i) => {
    if (i.label !== undefined) return [];
    return [opcode.get(i[0]), ...i.slice(1).map((o) => (typeof o !== 'object' ? o : 'to' in o ? at.get(o.to) : valueOf(o.value)))];
  }); // prettier-ignore

  // Known answers: what stands at each address, in the words of the handlers.
  const instructions = new Map();
  let start = 0;
  for (const i of code) {
    if (i.label !== undefined) continue;
    const [size, does, goes] = handlers.get(i[0]);
    const operands = i.slice(1).map((o) => (typeof o === 'object' && 'to' in o ? at.get(o.to) : o));
    instructions.set(start, { number: opcode.get(i[0]), name: i[0], length: size + 1, operands, does, goes });
    start += size + 1;
  }
  // The registers at the beginning. Behind the arguments stand the names that the function uses and did not declare.
  const registersFor = (args) => [...args, ...free.map((name) => globalThis[name])];

  const byte = (at) => (inText ? `C.charCodeAt(${at})` : `C[${at}]`);
  const body = shuffled(used, pick).map((name) => {
    const [size, does, goes = `p = p + ${size + 1};`] = handlers.get(name);
    const operand = (t) => t.replace(/#(\d)/g, inText ? 'K[$$$1]' : '$$$1').replace(/\$(\d)/g, byte('p + $1'));
    const waste = junk && does ? 'x = (x ^ $1) * 31 & 65535;' : ''; // x * x + x is always even
    const never = waste && `if ((x * x + x) % 2 === 0) { x = x + ${pick(99)}; } else { r[0] = x; }`;
    return `if (o === ${opcode.get(name)}) { ${operand([waste, does, goes, never].filter(Boolean).join(' '))} }`;
  });
  const head = junk ? 'let p = 0; let x = 7;' : 'let p = 0;';
  let interpreter = `function vm(C, r, K) { ${head} while (true) { const o = ${byte('p')}; ${body.join('\nelse ')} } }`;
  const words = inText ? literal(String.fromCharCode(...program)) : `[${program.map(literal)}]`;
  const text = inText ? String.fromCharCode(...program) : program;
  const given = (args) => [text, registersFor(args), ...(inText ? [constants] : [])]; // What vm() is called with
  let layers = [{ instructions, registersFor, given }];
  let call = (list) => `${words}, [${list}]${inText ? `, [${constants.map(literal)}]` : ''}`;
  for (let n = 0; n < nested; n++) {
    const outer = compile(interpreter, { seed: seed + n + 1 });
    const inner = call;
    const [own] = outer.layers;
    const [inside] = layers;
    ({ interpreter } = outer);
    const around = {
      instructions: own.instructions,
      registersFor: (args) => own.registersFor(inside.given(args)),
      given: (args) => own.given(inside.given(args)),
    };
    layers = [around, ...layers];
    call = (list) => outer.start(inner(list));
  }
  const written = (v) => (typeof v === 'function' ? v.name : JSON.stringify(v));
  return {
    interpreter,
    start: call,
    program,
    params: [...params, ...free],
    opcode,
    layers, // The outermost VM first: { instructions, registersFor(args) }
    source: (args) => `${interpreter}\nvm(${call([...args.map(written), ...free].join(', '))})`,
    expected: (args) => new Function(`return ${source}`)()(...structuredClone(args)),
  };
}
const literal = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));

// Instructions whose results nobody reads, and jumps over numbers that never run.
function withJunk(code, pick) {
  const top = Math.max(...code.flatMap((i) => (Array.isArray(i) ? i.slice(1).filter((o) => typeof o === 'number') : []))); // prettier-ignore
  const [a, b] = [top + 1, top + 2];
  let label = 1e6;
  const out = [['NUM', a, { value: 5 }], ['NUM', b, { value: 9 }]]; // prettier-ignore
  for (const i of code) {
    out.push(i);
    const kind = pick(6);
    if (kind === 0) out.push(['BIN +', a, a, b]);
    if (kind === 1) out.push(['BIN ^', b, a, b]);
    if (kind === 2) out.push(['JUMP', { to: ++label }], ['NUM', 0, { value: pick(1000) }], { label });
  }
  return out;
}

// Puts operations that look alike under one opcode, and the pair that comes most often into one instruction.
function merge(code, handlers, pick) {
  const names = [...new Set(code.map((i) => i[0]))].filter((n) => n?.startsWith('BIN'));
  const groups = new Map();
  shuffled(names, pick).forEach((name, n) => {
    const group = `MANY${n % 2}`;
    groups.set(name, [group, [...groups.values()].filter(([g]) => g === group).length]);
  });
  for (const group of ['MANY0', 'MANY1']) {
    const those = [...groups].filter(([, [g]]) => g === group);
    const text = those.map(([name, [, n]]) => `if ($4 === ${n}) { ${handlers.get(name)[1]} }`).join(' else ');
    if (those.length) handlers.set(group, [4, text]);
  }
  const one = code.map((i) => (groups.has(i[0]) ? [groups.get(i[0])[0], ...i.slice(1), groups.get(i[0])[1]] : i));
  const out = [];
  handlers.set('NUM GET', [5, 'r[$1] = #2; r[$3] = r[$4][r[$5]];']);
  for (const i of one) {
    const last = out.at(-1);
    if (i[0] === 'GET' && last?.[0] === 'NUM') out[out.length - 1] = ['NUM GET', ...last.slice(1), ...i.slice(1)];
    else out.push(i);
  }
  return out;
}
