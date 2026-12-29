// Prettier's parser turns `a && (b && c)` into `(a && b) && c`, because that prints better, and the nodes it makes for
// this have no place in the text. Whoever cuts text by the places of nodes needs the tree as it was written, so the
// groups are read again from the brackets that stand between the operands.

const isLost = (node) => node.type === 'LogicalExpression' && typeof node.start !== 'number';
const isPart = (node, operator) => isLost(node) && node.operator === operator;
function operandsOf(node, operator) {
  return isPart(node, operator) ? [node.left, node.right].flatMap((x) => operandsOf(x, operator)) : [node];
}

// Steps over white space and comments, to the next or to the last letter of code.
class Code {
  #ends;
  #starts;
  constructor(text, comments = []) {
    this.text = text;
    this.#ends = new Map(comments.map((c) => [c.start, c.end]));
    this.#starts = new Map(comments.map((c) => [c.end, c.start]));
  }
  next(at) {
    for (;;) {
      if (this.#ends.has(at)) at = this.#ends.get(at);
      else if (/\s/.test(this.text[at] ?? '')) at++;
      else return at;
    }
  }
  // The place right behind the last letter of code before `at`.
  before(at) {
    for (;;) {
      if (this.#starts.has(at)) at = this.#starts.get(at);
      else if (/\s/.test(this.text[at - 1] ?? '')) at--;
      else return at;
    }
  }
}

// { node, from, to }: a part with the brackets around it.
function joined(operator, parts) {
  return parts.reduce((left, right) => {
    const { from } = left;
    const { to } = right;
    const node = { type: 'LogicalExpression', operator, left: left.node, right: right.node, start: from, end: to };
    return { node, from, to };
  });
}

function regrouped(top, code) {
  const { operator } = top;
  const groups = [{ parts: [] }]; // The brackets that are open, each with what stands in it so far
  const close = (to) => {
    const group = groups.at(-1);
    const { node, from } = joined(operator, group.parts);
    // One that was opened before the first operand holds everything since then.
    const opened = groups.length > 1 ? group.from : code.before(from) - 1;
    if (groups.length > 1) groups.pop();
    else group.parts = [];
    groups.at(-1).parts.push({ node, from: opened, to });
  };
  const operands = operandsOf(top, operator);
  // An operand can be such a group of another operator, and needs its place first.
  for (const node of operands.filter(isLost)) Object.assign(node, regrouped(node, code));
  operands.forEach((node, n) => {
    groups.at(-1).parts.push({ node, from: node.start, to: node.end });
    let at = code.next(node.end);
    const isLast = n === operands.length - 1;
    while (code.text[at] === ')' && (!isLast || groups.length > 1)) {
      close(at + 1);
      at = code.next(at + 1);
    }
    if (isLast) return;
    at = code.next(at + operator.length);
    while (at < operands[n + 1].start) {
      if (code.text[at] !== '(') throw new Error('Only brackets can stand between two operands');
      groups.push({ from: at, parts: [] });
      at = code.next(at + 1);
    }
  });
  return joined(operator, groups[0].parts).node;
}

/** Puts the groups of `ast` back as `text` has them. `nodes`: all nodes of the tree, those above others first. */
export function regroup(ast, text, nodes) {
  const lost = nodes.filter(isLost);
  const code = lost.length ? new Code(text, ast.comments) : null;
  // The one above gives all below it their places; what it took apart is in the tree no more.
  const taken = new Set();
  for (const node of lost) {
    if (taken.has(node) || !isLost(node)) continue;
    const take = (x) => {
      if (!isPart(x, node.operator)) return;
      taken.add(x);
      take(x.left);
      take(x.right);
    };
    take(node);
    Object.assign(node, regrouped(node, code));
  }
  return ast;
}
