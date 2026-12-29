// Changes parts of a script and leaves the rest of its text as it is. What a node becomes is made when it is asked
// for, so it holds what became of the nodes inside of it.
import { below } from './scopes.js';

const SINGLE =
  /^(Identifier|ThisExpression|MemberExpression|CallExpression|TemplateLiteral|ArrayExpression|MetaProperty|Super)$/;
const LISTS = { Program: 'body', BlockStatement: 'body', StaticBlock: 'body', SwitchCase: 'consequent' };

// The statements of a node that holds a list of them.
export const listOf = (node) => node?.[LISTS[node?.type]];
export const isListed = (node, parent) => !!listOf(parent)?.includes(node);

export class Rewrite {
  #made = new Map();
  constructor(text, parents) {
    Object.assign(this, { text, parents });
  }
  get size() {
    return this.#made.size;
  }
  has(node) {
    return this.#made.has(node);
  }
  // The first change of a node counts.
  set(node, make) {
    if (this.#made.has(node)) return false;
    this.#made.set(node, make);
    return true;
  }
  // The same for a statement: `make` gives any number of statements.
  put(node, make) {
    const listed = isListed(node, this.parents.get(node));
    return this.set(node, () => (listed ? `;${make()}` : `{${make()}}`));
  }
  of(node) {
    return this.#made.get(node)?.() ?? this.inside(node);
  }
  inside(node) {
    if (node.shorthand) {
      const value = this.of(node.value);
      const isSame = value === this.text.slice(node.value.start, node.value.end);
      return isSame ? value : `${node.key.name}: ${value}`;
    }
    let out = '';
    let at = node.start;
    for (const x of below(node)) {
      if (x.start < at) continue;
      out += this.text.slice(at, x.start) + this.of(x);
      at = x.end;
    }
    return out + this.text.slice(at, node.end);
  }
  // As a part of a larger expression.
  part(node) {
    const isPlain = SINGLE.test(node.type) && !this.has(node);
    return isPlain ? this.of(node) : `(${this.of(node)})`;
  }
  statement(node) {
    return `(${this.of(node)});`;
  }
}
