// Turns a small part of JavaScript into instructions for a register machine. Both machines of the blind VM are fed
// from it.
// An instruction is { op, d, a, b, … }: d is the register that is written, the others are read. Labels stand in the
// list.
import { parse } from 'acorn';

const BINARY = {
  '+': 'add',
  '-': 'sub',
  '*': 'mul',
  '/': 'div',
  '%': 'mod',
  '^': 'xor',
  '&': 'and',
  '|': 'or',
  '<<': 'shl',
  '>>': 'sar',
  '>>>': 'shr',
  '<': 'lt',
  '<=': 'le',
  '>': 'gt',
  '>=': 'ge',
  '===': 'eq',
  '!==': 'ne',
};
const UNARY = { '-': 'neg', '!': 'not', '~': 'inv', typeof: 'type' };

/** The functions of a program, `main` first, each as { name, parameters, registers, code }. */
export function instructionsOf(source) {
  const declared = parse(source, { ecmaVersion: 'latest' }).body;
  const names = declared.map((one) => one.id.name).sort((one, other) => (other === 'main') - (one === 'main'));
  return names.map((name) =>
    compileFunction(
      declared.find((one) => one.id.name === name),
      names,
    ),
  );
}

function compileFunction(node, functions) {
  const code = [];
  const locals = new Map();
  const loops = [];
  let used = 0;
  let labels = 0;
  let highest = 0;

  const emit = (op, fields) => code.push({ op, ...fields });
  const label = () => ({ label: labels++ });
  const take = () => {
    highest = Math.max(highest, used + 1);
    return used++;
  };
  const local = (name) => {
    if (!locals.has(name)) throw new Error(`${name} is not declared`);
    return locals.get(name);
  };

  const list = (items) => {
    const d = take();
    emit('array', { d });
    for (const item of items) {
      const before = used;
      emit('push', { a: d, b: value(item) });
      used = before;
    }
    return d;
  };

  const keyOf = (member) => (member.computed ? value(member.property) : text(member.property.name));
  const text = (words) => {
    const d = take();
    emit('text', { d, text: words });
    return d;
  };

  const expressions = {
    Literal(node) {
      if (typeof node.value === 'string') return text(node.value);
      const d = take();
      if (typeof node.value === 'number') emit('number', { d, number: node.value });
      else emit('word', { d, word: node.value });
      return d;
    },
    Identifier(node) {
      if (locals.has(node.name)) return locals.get(node.name);
      const d = take();
      if (node.name === 'undefined') emit('word', { d, word: undefined });
      else emit('global', { d, text: node.name });
      return d;
    },
    BinaryExpression(node) {
      const a = value(node.left);
      const b = value(node.right);
      const d = take();
      emit(BINARY[node.operator], { d, a, b });
      return d;
    },
    UnaryExpression(node) {
      const a = value(node.argument);
      const d = take();
      emit(UNARY[node.operator], { d, a });
      return d;
    },
    LogicalExpression(node) {
      const d = take();
      const end = label();
      emit('move', { d, a: value(node.left) });
      emit(node.operator === '&&' ? 'jumpfalse' : 'jumptrue', { a: d, to: end.label });
      emit('move', { d, a: value(node.right) });
      code.push(end);
      return d;
    },
    ConditionalExpression(node) {
      const d = take();
      const other = label();
      const end = label();
      emit('jumpfalse', { a: value(node.test), to: other.label });
      emit('move', { d, a: value(node.consequent) });
      emit('jump', { to: end.label });
      code.push(other);
      emit('move', { d, a: value(node.alternate) });
      code.push(end);
      return d;
    },
    MemberExpression(node) {
      const a = value(node.object);
      const b = keyOf(node);
      const d = take();
      emit('get', { d, a, b });
      return d;
    },
    ArrayExpression: (node) => list(node.elements),
    ObjectExpression(node) {
      const d = take();
      emit('object', { d });
      for (const { key, value: held } of node.properties) {
        const before = used;
        const b = text(key.name ?? key.value);
        emit('set', { a: d, b, c: value(held) });
        used = before;
      }
      return d;
    },
    CallExpression(node) {
      const { callee } = node;
      const d = take();
      if (functions.includes(callee.name)) {
        emit('local', { d, name: callee.name, b: list(node.arguments) });
        return d;
      }
      const owner =
        callee.type === 'MemberExpression' ? value(callee.object) : value({ type: 'Identifier', name: 'undefined' });
      const f = take();
      if (callee.type === 'MemberExpression') emit('get', { d: f, a: owner, b: keyOf(callee) });
      else emit('move', { d: f, a: value(callee) });
      emit('call', { d, a: f, b: owner, c: list(node.arguments) });
      return d;
    },
    AssignmentExpression(node) {
      const operator = node.operator.slice(0, -1);
      if (node.left.type === 'Identifier') {
        const d = local(node.left.name);
        const right = value(node.right);
        if (operator) emit(BINARY[operator], { d, a: d, b: right });
        else emit('move', { d, a: right });
        return d;
      }
      const a = value(node.left.object);
      const b = keyOf(node.left);
      if (!operator) {
        const c = value(node.right);
        emit('set', { a, b, c });
        return c;
      }
      const old = take();
      emit('get', { d: old, a, b });
      const c = take();
      emit(BINARY[operator], { d: c, a: old, b: value(node.right) });
      emit('set', { a, b, c });
      return c;
    },
    UpdateExpression(node) {
      const d = local(node.argument.name);
      const one = take();
      emit('number', { d: one, number: 1 });
      emit(node.operator === '++' ? 'add' : 'sub', { d, a: d, b: one });
      return d;
    },
  };

  function value(node) {
    const compile = expressions[node.type];
    if (!compile) throw new Error(`The blind VM's language has no ${node.type}`);
    return compile(node);
  }

  const alone = (node) => {
    const before = used;
    const result = value(node);
    used = before;
    return result;
  };

  const loop = (test, body, update) => {
    const start = label();
    const next = label();
    const end = label();
    code.push(start);
    if (test) emit('jumpfalse', { a: alone(test), to: end.label });
    loops.push({ next, end });
    statement(body);
    loops.pop();
    code.push(next);
    if (update) alone(update);
    emit('jump', { to: start.label });
    code.push(end);
  };

  const statements = {
    VariableDeclaration(node) {
      for (const { id, init } of node.declarations) {
        const d = take();
        const before = used;
        if (init) emit('move', { d, a: value(init) });
        used = before;
        locals.set(id.name, d);
      }
    },
    ExpressionStatement: (node) => alone(node.expression),
    BlockStatement(node) {
      const before = used;
      node.body.forEach(statement);
      used = before;
    },
    IfStatement(node) {
      const other = label();
      const end = label();
      emit('jumpfalse', { a: alone(node.test), to: other.label });
      statement(node.consequent);
      if (node.alternate) emit('jump', { to: end.label });
      code.push(other);
      if (node.alternate) statement(node.alternate);
      code.push(end);
    },
    WhileStatement: (node) => loop(node.test, node.body),
    ForStatement(node) {
      const before = used;
      if (node.init)
        statement(
          node.init.type === 'VariableDeclaration' ? node.init : { type: 'ExpressionStatement', expression: node.init },
        );
      loop(node.test, node.body, node.update);
      used = before;
    },
    BreakStatement: () => emit('jump', { to: loops.at(-1).end.label }),
    ContinueStatement: () => emit('jump', { to: loops.at(-1).next.label }),
    ReturnStatement: (node) => emit('return', { a: alone(node.argument) }),
    EmptyStatement() {},
  };

  function statement(node) {
    const compile = statements[node.type];
    if (!compile) throw new Error(`The blind VM's language has no ${node.type}`);
    compile(node);
  }

  node.params.forEach((parameter, index) => {
    const d = take();
    emit('argument', { d, index });
    locals.set(parameter.name, d);
  });
  node.body.body.forEach(statement);
  const last = take();
  emit('word', { d: last, word: undefined });
  emit('return', { a: last });
  return { name: node.id.name, parameters: node.params.length, registers: highest, code };
}
