// Writes a syntax tree as `c1-compare tree` does, one node in each line, to compare the parser in Rust with others.
import { below, isFunction, scopesOf, usedBy, walk } from '../src/scopes.js';

const FLAGS =
  'computed shorthand method static optional async generator expression prefix delegate await tail directive'.split(
    ' ',
  );
// Nodes that have a sign or the kind of a declaration in `operator` or `kind`
const HAS_KIND = /^(VariableDeclaration|Property|MethodDefinition)$/;
const bits = new DataView(new ArrayBuffer(8));

const plain = (text) =>
  [...Array(text.length).keys()]
    .map((n) => {
      const unit = text.charCodeAt(n);
      return unit > 32 && unit < 127 ? text[n] : `\\${unit.toString(16)}`;
    })
    .join('');
function literal({ value, regex, bigint }) {
  if (regex) return `/${plain(regex.pattern)}/${plain(regex.flags)}`;
  if (bigint) return `b${bigint}`;
  if (typeof value === 'string') return `t${plain(value)}`;
  if (typeof value !== 'number') return String(value);
  bits.setFloat64(0, value);
  return `n${bits.getBigUint64(0).toString(16).padStart(16, '0')}`;
}
function says(node) {
  const { type } = node;
  if (type === 'Identifier' || type === 'PrivateIdentifier') return plain(node.name);
  if (type === 'Literal') return literal(node);
  if (type === 'TemplateElement') {
    const { raw, cooked } = node.value;
    return `${plain(raw)} ${typeof cooked === 'string' ? plain(cooked) : 'none'}`;
  }
  return plain(node.operator ?? (HAS_KIND.test(type) ? node.kind : ''));
}
const isMarked = (node, flag) =>
  flag === 'expression' ? isFunction(node) && node.expression : node[flag] && node.type !== 'ExpressionStatement';

/** The lines of a tree. `inBrackets`: whether a node that stands in brackets is a node of its own. */
export function written(root) {
  const out = [];
  const left = [[root, '', 0, false]];
  while (left.length) {
    const [node, field, n, isInBrackets] = left.pop();
    if (node.type === 'ParenthesizedExpression') {
      left.push([node.expression, field, n, true]);
      continue;
    }
    const flags = FLAGS.filter((flag) => (flag === 'directive' ? node.directive !== undefined : isMarked(node, flag)));
    if (isInBrackets) flags.push('brackets');
    const elements = node.elements?.length ?? 0;
    const said = [says(node), ...flags].join(' ');
    out.push(`${field}${n} ${node.type} ${node.start} ${node.end} ${said} ${elements}\n`);
    const parts = [];
    const those = new Set(below(node));
    for (const key of Object.keys(node)) {
      const list = Array.isArray(node[key]) ? node[key] : [node[key]];
      list.forEach((part, n) => {
        if (those.has(part) && !(key === 'key' && node.shorthand)) parts.push([part, key, n, false]);
      });
    }
    const startOf = (part) => (part.type === 'ParenthesizedExpression' ? startOf(part.expression) : part.start);
    const order = (a, b) => startOf(a[0]) - startOf(b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] - b[2]);
    left.push(...parts.sort(order).reverse());
  }
  return out.join('');
}
/** The variables of a tree, as `c1-compare scope` writes them */
export function writtenScopes(root) {
  const found = scopesOf(root);
  const { variables, of, assigned, isOpen } = found;
  const starts = (nodes) => nodes.map((node) => `${node.start},`).join('');
  const out = variables.map((one, n) => {
    const { name, kind, at, init, declared, refs, writes, isCaught } = one;
    const lists = [declared, refs, writes].map(starts).join(' ');
    const said = `${plain(name)} ${n} ${kind} ${at.start} ${init?.start ?? -1} ${lists}`;
    return `${said}${isCaught ? ' caught' : ''}\n`;
  });
  const numbers = new Map(variables.map((one, n) => [one, n]));
  for (const node of walk(root)) {
    if (of.has(node)) out.push(`${node.start} ${of.get(node) ? numbers.get(of.get(node)) : 'outside'}\n`);
  }
  const names = [...assigned].sort().map((name) => `${plain(name)} `);
  const used = root.body.length ? usedBy(root.body[0], found) : { variables: new Set(), names: new Set() };
  const outer = starts([...used.variables].map((one) => one.declared[0]));
  out.push(...names, `${isOpen} ${outer} ${used.names.size}\n`);
  return out.join('');
}
/** The same number as `c1-compare trees` makes of it */
export function numberOf(text) {
  let n = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) n = Math.imul(n ^ text.charCodeAt(at), 0x01000193);
  return (n >>> 0).toString(16).padStart(8, '0');
}
