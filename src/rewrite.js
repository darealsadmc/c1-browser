// Changes parts of a script and leaves the rest of its text as it is. What a node becomes is made when it is asked
// for, so it holds what became of the nodes inside of it.
import { written } from './constants.js';
import { bare, firstOf, kept, lastOf, madeFor } from './origins.js';
import { below } from './scopes.js';

const SINGLE =
  /^(Identifier|ThisExpression|MemberExpression|CallExpression|TemplateLiteral|ArrayExpression|MetaProperty|Super)$/;
const LISTS = { Program: 'body', BlockStatement: 'body', StaticBlock: 'body', SwitchCase: 'consequent' };

// The statements of a node that holds a list of them.
export const listOf = (node) => node?.[LISTS[node?.type]];
export const isListed = (node, parent) => !!listOf(parent)?.includes(node);

// Nodes that were made and stand nowhere in the text: copy -> { from, parts: Map(node in `from` -> what is there) }.
const copies = new WeakMap();
/** A copy of a node with other parts, such as `{ right }`. It is written with the text of the first one around them. */
export function withParts(node, parts) {
  const copy = { ...node, ...parts };
  const { from, parts: before } = copies.get(node) ?? { from: node, parts: new Map() };
  const now = new Map(before);
  const change = (old, made) => {
    if (old === made) return;
    const first = [...before].find(([, x]) => x === old)?.[0] ?? old;
    now.set(first, made);
  };
  for (const [key, made] of Object.entries(parts)) {
    if (Array.isArray(made)) made.forEach((x, n) => change(node[key][n], x));
    else change(node[key], made);
  }
  copies.set(copy, { from, parts: now });
  return copy;
}
// The text of a node that was made and is no copy.
const MADE = {
  Literal: ({ value }) => written(value),
  EmptyStatement: () => ';',
  ExpressionStatement: ({ expression }, of) => `(${of(expression)});`,
  AssignmentExpression: ({ operator, left, right }, of) => `${of(left)} ${operator} (${of(right)})`,
};

// A text that was put there and would now be the directive.
const isStrictText = ({ type, directive }, made) =>
  type === 'ExpressionStatement' &&
  directive === undefined &&
  made.length < 60 &&
  /^(["'])use strict\1$/.test(bare(made));

// Whether two pieces of code that meet would be read as something else: `return` and `true`, `-` and `-1`, `/` and a
// regular expression, `<` and `!--`.
const LETTER = /[\w$\\]|[^\0-\x7f]/;
const growTogether = (last, first) =>
  (LETTER.test(last) && LETTER.test(first[0])) ||
  (last === first[0] && /[-+/]/.test(last)) ||
  (last === '/' && first[0] === '*') ||
  (last === '<' && first === '!--');

export class Rewrite {
  #made = new Map();
  #named = new Map(); // Property with a key in brackets -> { name, start, end } of the brackets
  /** `isMarked`: every piece gets a mark that says where it comes from, see src/origins.js. */
  constructor(text, parents, isMarked = false) {
    Object.assign(this, { text, parents, isMarked });
  }
  // Another one for the same text, without the changes of this one.
  fresh() {
    return new Rewrite(this.text, this.parents, this.isMarked);
  }
  /** A piece of the text as it is. */
  piece(start, end) {
    // Without a place `slice` would give the whole script.
    if (!(start >= 0 && end >= start)) throw new Error(`no text from ${start} to ${end}`);
    const text = this.text.slice(start, end);
    return this.isMarked && text ? kept(text, start) : text;
  }
  get size() {
    return this.#made.size + this.#named.size;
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
    let made;
    try {
      made = this.#made.get(node)?.();
    } catch (error) {
      error.node ??= node; // The innermost one says best where it was
      throw error;
    }
    if (made === undefined || made === null) return this.inside(node);
    return this.isMarked && made ? madeFor(made, node.start) : made;
  }
  inside(node) {
    if (node.shorthand) {
      const value = this.of(node.value);
      const isSame = bare(value) === this.text.slice(node.value.start, node.value.end);
      return isSame ? value : `${node.key.name}: ${value}`;
    }
    const copy = copies.get(node);
    if (!copy && node.start === undefined) {
      if (!Object.hasOwn(MADE, node.type)) throw new Error(`no text for a ${node.type} that was made`);
      return MADE[node.type](node, (x) => this.of(x));
    }
    const named = this.#named.get(node);
    return this.joined(copy ? copy.from : node, below(copy ? copy.from : node), (x) => {
      if (named && x === node.key) return named;
      const part = copy?.parts.get(x);
      return { made: part ? `(${this.of(part)})` : this.of(x), start: x.start, end: x.end };
    });
  }
  /**
   * The text of `node` with something else in the place of `parts`, which stand in it in their order. This is the only
   * place where made code and the code beside it are put together: test/one-joining.test.js.
   */
  joined(node, parts, make, piece = (start, end) => this.piece(start, end)) {
    let out = '';
    let at = node.start;
    for (const x of parts) {
      if (x.start < at) continue;
      const { made, start, end } = make(x);
      out += piece(at, start);
      if (x.type === 'TemplateElement')
        out += made; // Text, and no code
      else out += isStrictText(node, made) ? `(${made})` : this.#apart(start, end, made);
      at = end;
    }
    return out + piece(at, node.end);
  }
  // What is made for a place, with a blank or brackets where it would grow together with what stands beside it.
  #apart(start, end, made) {
    const [before, after] = [this.text.charAt(start - 1), this.text.charAt(end)];
    if (after === '.' && made.length < 60 && /^\d\w*$/.test(bare(made))) return `(${made})`; // 5.x is no script
    const left = growTogether(before, firstOf(made, 3)) ? ' ' : '';
    const right = growTogether(lastOf(made), this.text.slice(end, end + 3)) ? ' ' : '';
    return left + made + right;
  }
  /** `['a']: 1` as `a: 1`. Gives false when more than the key stands between the brackets, such as a remark. */
  nameKey(node, name) {
    const { start, end } = node.key;
    const open = /\[[\s(]*$/.exec(this.text.slice(node.start, start));
    const close = /^[\s)]*\]/.exec(this.text.slice(end, node.end));
    if (!open || !close) return false;
    this.#named.set(node, { made: name, start: node.start + open.index, end: end + close[0].length });
    return true;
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
