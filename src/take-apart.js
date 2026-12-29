// An object that never leaves its function is only a set of variables: `const s = { at: 3 }; s.at = 5` becomes
// `let s_at = 3; s_at = 5`. This is done for objects that decide which block of a loop is next, see unflatten.js.
import { walk } from './scopes.js';

const LOOP = /^(For|While|DoWhile)Statement$/;

export function takeApart(round) {
  const { scope } = round;
  const wanted = new Set();
  for (const node of round.each(round.nodes)) {
    if (!LOOP.test(node.type)) continue;
    const first = node.body.type === 'BlockStatement' ? node.body.body[0] : node.body;
    const chooses = { SwitchStatement: 'discriminant', IfStatement: 'test' }[first?.type];
    const parts = [node.test, chooses && first[chooses], first?.type === 'VariableDeclaration' && first];
    for (const part of parts) {
      for (const x of part ? walk(part) : []) {
        const v = x.type === 'MemberExpression' && x.object.type === 'Identifier' ? scope.of.get(x.object) : null;
        if (v) wanted.add(v);
      }
    }
  }
  for (const variable of wanted) apart(round, variable);
}

function apart(round, variable) {
  const { change, scope, names, constants } = round;
  const { init, writes, declared, refs, kind } = variable;
  if (round.isShared(variable)) return;
  if (!init || writes.length || declared.length !== 1 || !/^(var|let|const)$/.test(kind)) return;
  const declarator = scope.parents.get(declared[0]);
  const declaration = scope.parents.get(declarator);
  if (declarator.type !== 'VariableDeclarator' || declarator.id !== declared[0] || change.has(declaration)) return;
  if (/^For/.test(scope.parents.get(declaration).type)) return;
  const isEmpty = init.type === 'ObjectExpression' && !init.properties.length;
  const parts = isEmpty ? new Map() : partsOf(init, constants);
  if (!parts) return;
  // Reading a part of what does not exist yet is an error.
  if (!refs.every((id) => round.exists(variable, id))) return;
  const uses = refs.map((id) => useOf(scope, constants, id));
  // A part that `{}` gets later is undefined until then.
  if (isEmpty) for (const use of uses) if (use && !(use.key in Object.prototype)) parts.set(use.key, null);
  // What another step changed in this round is looked at again in the next one.
  if (!uses.every((use) => use && parts.has(use.key) && !change.has(use.node))) return;

  const own = new Map();
  for (const key of parts.keys()) {
    const base = `${variable.name}_${key.replace(/[^\w$]/g, '_')}`;
    let name = base;
    for (let n = 2; names.has(name) || scope.assigned.has(name); n++) name = `${base}_${n}`;
    names.add(name);
    own.set(key, name);
  }
  const made = [...parts].map(([key, value]) => `${own.get(key)}${value ? ` = ${change.part(value)}` : ''}`);
  const others = declaration.declarations;
  change.set(declaration, () => {
    const list = others.flatMap((d) => (d === declarator ? made : [change.of(d)]));
    return `${kind === 'const' ? 'let' : kind} ${list.join(', ')};`;
  });
  for (const { node, key } of uses) change.set(node, () => own.get(key));
  round.isLinked = true;
  round.count('objects');
}

// The parts of `{ a: 1, 'b': x }` or `[1, x]` in their order, or null if anything about it is special.
function partsOf(init, constants) {
  const parts = new Map();
  if (init.type === 'ArrayExpression') {
    if (init.elements.some((x) => !x || x.type === 'SpreadElement')) return null;
    init.elements.forEach((x, n) => parts.set(String(n), x));
  } else if (init.type === 'ObjectExpression') {
    for (const p of init.properties) {
      if (p.type !== 'Property' || p.kind !== 'init' || p.method || p.shorthand) return null;
      const key = keyOf(p.key, p.computed, constants);
      if (key === null || key === '__proto__' || parts.has(key)) return null;
      parts.set(key, p.value);
    }
  }
  return parts.size ? parts : null;
}
function keyOf(node, isComputed, constants) {
  if (!isComputed && node.type === 'Identifier') return node.name;
  const known = constants.get(node);
  return known && /^(string|number)$/.test(typeof known.v) ? String(known.v) : null;
}
// The part that is read or written there. A call would get the object as `this`.
function useOf(scope, constants, id) {
  const node = scope.parents.get(id);
  if (node?.type !== 'MemberExpression' || node.object !== id || node.optional) return null;
  const above = scope.parents.get(node);
  if (/^(CallExpression|TaggedTemplateExpression)$/.test(above.type) && (above.callee ?? above.tag) === node)
    return null;
  if (above.type === 'UnaryExpression' && above.operator === 'delete') return null;
  const key = keyOf(node.property, node.computed, constants);
  return key === null ? null : { node, key };
}
