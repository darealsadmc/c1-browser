// The syntax tree of a script, and which variable each name in it stands for.
import { parsers } from './parser.js';
import { regroup } from './regroup.js';

const ASIDE = new Set(['loc', 'range', 'extra', 'comments', 'directives', 'parent']);
const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;

// The parser reads a text as a classic script or as a module by the name of its file.
const CLASSIC = 'script.cjs';
const MODULE = 'script.mjs';
const treeOf = (text, filepath) => parsers.acorn.parse(text, { originalText: text, filepath });
/**
 * The syntax tree of a script. It is read as a classic script, where `await` is a name like others, and only as a
 * module when it is none: a recording does not say which it was.
 */
export function parse(text) {
  let ast;
  try {
    ast = treeOf(text, CLASSIC);
  } catch {
    ast = treeOf(text, 'script.js');
  }
  return regroup(ast, text, [...walk(ast)]);
}
/** The name of a file with which another parser reads this text in the same way. */
export function fileFor(text) {
  if (!/\b(?:await|import|export)\b/.test(text)) return CLASSIC;
  try {
    treeOf(text, CLASSIC);
    return CLASSIC;
  } catch {
    return MODULE;
  }
}
export const isFunction = (node) => FUNCTION.test(node?.type);

// The nodes right below one, in the order of the text. A short property `{ a }` has only its value.
export function below(node) {
  const out = [];
  for (const key of Object.keys(node)) {
    if (ASIDE.has(key) || (key === 'key' && node.shorthand)) continue;
    for (const x of Array.isArray(node[key]) ? node[key] : [node[key]]) if (typeof x?.type === 'string') out.push(x);
  }
  return out.sort((a, b) => a.start - b.start);
}
export function* walk(node) {
  yield node;
  for (const x of below(node)) yield* walk(x);
}

// Whether an identifier is only a name of something and stands for no variable.
function isLabel(node, parent) {
  switch (parent?.type) {
    case 'MemberExpression':
      return parent.property === node && !parent.computed;
    case 'Property':
    case 'MethodDefinition':
    case 'PropertyDefinition':
      return parent.key === node && !parent.computed && parent.value !== node;
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'MetaProperty':
    case 'ExportSpecifier':
    case 'ExportAllDeclaration':
      return true;
    case 'ImportSpecifier':
      return parent.local !== node;
    default:
      return false;
  }
}
// The identifiers that a pattern such as `{ a, b: [c = 1] }` gives a value to.
export function targetsOf(node) {
  switch (node?.type) {
    case 'Identifier':
      return [node];
    case 'ObjectPattern':
      return node.properties.flatMap((p) => targetsOf(p.type === 'RestElement' ? p : p.value));
    case 'ArrayPattern':
      return node.elements.flatMap(targetsOf);
    case 'AssignmentPattern':
      return targetsOf(node.left);
    case 'RestElement':
      return targetsOf(node.argument);
    default:
      return [];
  }
}

// A variable: { name, kind, scope, at: node that declares it, init, refs: identifiers that use it, writes: those that
// give it a value after its declaration }. `kind` is var, let, const, class, function, name, param, catch or import.
// `isCaught`: a `var` with the name of the caught error around it. Both have to keep one name, and what is in it
// depends on the place, so nothing may be concluded about its value.
class Scope {
  names = new Map();
  constructor(node, above, isBody) {
    Object.assign(this, { node, above, isBody });
  }
  find(name) {
    for (let s = this; s; s = s.above) if (s.names.has(name)) return s.names.get(name);
    return null;
  }
  get body() {
    return this.isBody ? this : this.above.body;
  }
  declare(id, kind, at, init = null) {
    const old = this.names.get(id.name);
    if (old) {
      if (init || kind === 'function') old.writes.push(id);
      old.declared.push(id);
      return;
    }
    const variable = { name: id.name, kind, scope: this, at, init, refs: [], writes: [], declared: [id] };
    this.names.set(id.name, variable);
  }
  // `catch (e) { var e = 1; }` declares `e` for the function and gives the value to the caught error.
  shareCaught(name) {
    let s = this;
    while (s !== this.body && s.names.get(name)?.kind !== 'catch') s = s.above;
    if (s === this.body) return;
    const [caught, variable] = [s.names.get(name), this.body.names.get(name)];
    variable.declared.push(...caught.declared);
    variable.writes.push(...caught.declared);
    Object.assign(variable, { isCaught: true, init: null });
    s.names.set(name, variable);
  }
}

// { ast, parents: Map node -> node above, scopes: Map node -> Scope, variables: all of them,
//   of: Map identifier -> variable or null for a name that no declaration in the script gives,
//   assigned: names of that kind that the script gives a value to, so they may no longer be what they were,
//   isOpen: whether code that is not here can see the variables (`eval`, `with`) }
export function scopesOf(ast) {
  const parents = new Map();
  const scopes = new Map();
  const all = [];
  const outside = new Map(); // Function -> the scope of its parameters
  let isOpen = false;
  const open = (node, above, isBody) => {
    const s = new Scope(node, above, isBody);
    scopes.set(node, s);
    all.push(s);
    return s;
  };
  const visit = (node, parent, scope) => {
    parents.set(node, parent);
    let inner = scope;
    let params = null;
    if (node.type === 'WithStatement') isOpen = true;
    if (isFunction(node)) {
      if (node.type === 'FunctionDeclaration' && node.id) scope.body.declare(node.id, 'function', node, node);
      inner = open(node, scope, true);
      if (node.type === 'FunctionExpression' && node.id) inner.declare(node.id, 'name', node, node);
      for (const p of node.params) for (const id of targetsOf(p)) inner.declare(id, 'param', node);
      // A default value sees the parameters and what is outside, never what the body declares.
      params = new Scope(node, scope, true);
      params.names = new Map(inner.names);
      outside.set(node, params);
    } else if (node.type === 'StaticBlock') inner = open(node, scope, true);
    else if (/^Class/.test(node.type) && node.type !== 'ClassBody') {
      if (node.type === 'ClassDeclaration' && node.id) scope.declare(node.id, 'class', node, node);
      inner = open(node, scope, false);
      if (node.type === 'ClassExpression' && node.id) inner.declare(node.id, 'name', node, node);
    } else if (/^(BlockStatement|For(In|Of)?Statement|SwitchStatement|CatchClause)$/.test(node.type)) {
      const isOwn = node.type === 'BlockStatement' && isFunction(parent);
      if (!isOwn) inner = open(node, scope, false);
      if (node.type === 'CatchClause') for (const id of targetsOf(node.param)) inner.declare(id, 'catch', node);
    } else if (node.type === 'VariableDeclaration') {
      const where = node.kind === 'var' ? scope.body : scope;
      for (const d of node.declarations)
        for (const id of targetsOf(d.id)) {
          where.declare(id, node.kind, d, d.id === id ? d.init : null);
          if (node.kind === 'var') scope.shareCaught(id.name);
        }
    } else if (/^Import(Default|Namespace)?Specifier$/.test(node.type)) scope.declare(node.local, 'import', node);
    for (const x of below(node)) visit(x, node, params && x !== node.body ? params : inner);
  };
  const program = open(ast, null, true);
  visit(ast, null, program);

  const of = new Map();
  const resolve = (node, scope) => {
    const inner = scopes.get(node) ?? scope;
    if (node.type === 'Identifier' && !isLabel(node, parents.get(node))) {
      // The name of a function stands for it outside, whatever the function itself calls so.
      const { type, id } = parents.get(node);
      const variable = (/^(Function|Class)Declaration$/.test(type) && id === node ? inner.above : inner).find(
        node.name,
      );
      if (!variable && node.name === 'eval' && parents.get(node).callee === node) isOpen = true;
      of.set(node, variable);
      if (variable && !variable.declared.includes(node)) variable.refs.push(node);
    }
    const params = outside.get(node);
    for (const x of below(node)) resolve(x, params && x !== node.body ? params : inner);
  };
  resolve(ast, program);
  const assigned = new Set();
  const write = (id) => {
    if (of.get(id)) of.get(id).writes.push(id);
    else if (of.has(id)) assigned.add(id.name);
  };
  for (const node of parents.keys()) {
    if (node.type === 'AssignmentExpression') targetsOf(node.left).forEach(write);
    else if (node.type === 'UpdateExpression') targetsOf(node.argument).forEach(write);
    else if (/^For(In|Of)Statement$/.test(node.type)) {
      const { left } = node;
      const ids = left.type === 'VariableDeclaration' ? left.declarations.map((d) => d.id) : [left];
      ids.flatMap(targetsOf).forEach(write);
    }
  }
  const variables = [...new Set(all.flatMap((s) => [...s.names.values()]))];
  return { ast, parents, scopes, variables, of, assigned, isOpen, program };
}
// The variables that a node uses and that are declared outside of it, and the names nobody declares.
export function usedBy(node, { of }) {
  const variables = new Set();
  const names = new Set();
  for (const x of walk(node)) {
    if (!of.has(x)) continue;
    const v = of.get(x);
    if (!v) names.add(x.name);
    else if (!v.declared.some((d) => d.start >= node.start && d.end <= node.end)) variables.add(v);
  }
  return { variables, names };
}
