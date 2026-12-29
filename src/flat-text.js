// Writes the blocks that src/unflatten.js found as JavaScript. A block is { id, body: [text], end }, see
// src/structure.js. Conditions are ['js', text, whether it only gives a value].
import { withSingleEntries } from './loop-entries.js';
import { bare } from './origins.js';
import { structure } from './structure.js';

export const EXIT = 'exit'; // The block behind the loop

/** The text of a graph of blocks, or null when no loop can stand for its jumps. `taken`: Set of labels in use. */
export function textOfBlocks(blocks, entry, taken) {
  const all = merged(blocks, entry);
  const list = joined(all.blocks, all.entry);
  const treeOf = (some) => {
    const tree = structure(some, all.entry, doing);
    return some.length > 1 && [...walkTree(tree)].some((s) => s.cases) ? null : tree;
  };
  let tree = treeOf(list);
  if (!tree) {
    const single = withSingleEntries(list, all.entry);
    tree = single && treeOf(single);
  }
  return tree && new Writer(tree, taken).text;
}

// Different states can lead to the same: 3 + 4 and 5 + 2. Blocks are the same when they do the same and go on to blocks
// that are the same. All are taken for the same at first, and parted as long as something tells them apart.
function merged(all, entry) {
  let classOf = new Map([...all.keys()].map((id) => [id, 0]));
  for (let count = 1; ;) {
    const numbers = new Map();
    const wayOf = (end) => {
      if (end.test) return [end.test, wayOf(end.yes), wayOf(end.no)];
      return end.go === undefined ? end : classOf.get(end.go);
    };
    const next = new Map();
    for (const [id, { body, end }] of all) {
      const text = bare(JSON.stringify([classOf.get(id), body, wayOf(end)]));
      if (!numbers.has(text)) numbers.set(text, numbers.size);
      next.set(id, numbers.get(text));
    }
    classOf = next;
    if (numbers.size === count) break;
    count = numbers.size;
  }
  const first = new Map();
  for (const id of all.keys()) if (!first.has(classOf.get(id))) first.set(classOf.get(id), id);
  const to = (id) => first.get(classOf.get(id));
  const moved = (end) => {
    if (end.test) return { ...end, yes: moved(end.yes), no: moved(end.no) };
    return end.go === undefined ? end : { go: to(end.go) };
  };
  const blocks = new Map();
  for (const id of first.values()) {
    const { body, end } = all.get(id);
    blocks.set(id, oneWay({ id, body, end: moved(end) }));
  }
  return { blocks, entry: to(entry) };
}

// Where both ways are one, the condition still does what it does.
function oneWay(block) {
  const { test, yes, no } = block.end;
  if (!test || yes.go === undefined || yes.go !== no.go) return block;
  const does = doing(test);
  return { ...block, body: does ? [...block.body, does] : block.body, end: yes };
}
const doing = (f) => (f[0] === '!' ? doing(f[1]) : f[2] ? null : `(${f[1]});`);

// Blocks that only one other goes to, and always, are one with it. Those that nobody reaches are gone.
function joined(all, entry) {
  const targets = (end) =>
    end.test ? [...targets(end.yes), ...targets(end.no)] : end.go === undefined ? [] : [end.go];
  // An empty block that only goes on is not there.
  const through = (id, seen = new Set()) => {
    const { body, end } = all.get(id);
    if (body.length || end.go === undefined || seen.has(id)) return id;
    return through(end.go, seen.add(id));
  };
  const passed = (end) => {
    if (end.test) return { test: end.test, yes: passed(end.yes), no: passed(end.no) };
    return end.go === undefined ? end : { go: through(end.go) };
  };
  for (const b of all.values()) b.end = passed(b.end);
  for (const [id, b] of all) all.set(id, oneWay(b));
  const count = new Map();
  const reached = new Set();
  const queue = [entry];
  while (queue.length) {
    const id = queue.pop();
    if (reached.has(id)) continue;
    reached.add(id);
    for (const t of targets(all.get(id).end)) {
      count.set(t, (count.get(t) ?? 0) + 1);
      queue.push(t);
    }
  }
  const gone = new Set();
  for (const id of reached) {
    if (gone.has(id)) continue;
    const b = all.get(id);
    for (let to = b.end.go; to !== undefined && to !== entry && to !== id && count.get(to) === 1; to = b.end.go) {
      const next = all.get(to);
      b.body.push(...next.body);
      b.end = next.end;
      gone.add(to);
    }
  }
  return [...reached].filter((id) => !gone.has(id)).map((id) => all.get(id));
}

function* walkTree(list) {
  for (const s of list) {
    yield s;
    for (const inner of [s.yes, s.no, s.loop, s.block]) if (inner) yield* walkTree(inner);
  }
}

// Writes the result of src/structure.js as JavaScript.
class Writer {
  #taken;
  #labels = new Map(); // Label -> its name, once something needs it
  #isLeft = false;
  constructor(tree, taken) {
    this.#taken = taken;
    const text = this.#list(tree, { isLast: true, near: null });
    this.text = this.#isLeft ? `${this.#nameOf(EXIT)}: {\n${text}\n}` : text;
  }
  #nameOf(label) {
    if (!this.#labels.has(label)) {
      let n = this.#labels.size + 1;
      while (this.#taken.has(`L${n}`)) n++;
      this.#taken.add(`L${n}`);
      this.#labels.set(label, `L${n}`);
    }
    return this.#labels.get(label);
  }
  // `isLast`: whether the code behind the loop comes next anyway. `near`: the loop that break and continue mean.
  #list(list, { isLast, near }) {
    return list
      .map((s, n) => this.#one(s, { isLast: isLast && n === list.length - 1, near }))
      .filter(Boolean)
      .join('\n');
  }
  #one(s, at) {
    if (s.plain !== undefined) return s.plain;
    if (s.stop === EXIT) {
      if (at.isLast) return '';
      this.#isLeft = true;
      return `break ${this.#nameOf(EXIT)};`;
    }
    if (s.stop !== undefined) return '';
    if (s.leave !== undefined) return s.leave === at.near ? 'break;' : `break ${this.#nameOf(s.leave)};`;
    if (s.again !== undefined) return s.again === at.near ? 'continue;' : `continue ${this.#nameOf(s.again)};`;
    if (s.test) {
      const no = this.#list(s.no, at);
      return `if (${condition(s.test)}) {\n${this.#list(s.yes, at)}\n}${no ? ` else {\n${no}\n}` : ''}`;
    }
    if (s.block) {
      const text = this.#list(s.block, { ...at, isLast: at.isLast });
      return this.#labels.has(s.label) ? `${this.#nameOf(s.label)}: {\n${text}\n}` : text;
    }
    const body = this.#list(s.loop, { isLast: false, near: s.label });
    const label = this.#labels.has(s.label) ? `${this.#nameOf(s.label)}: ` : '';
    if (s.until) return `${label}do {\n${body}\n} while (${condition(s.until)});`;
    return `${label}while (${s.while ? condition(s.while) : 'true'}) {\n${body}\n}`;
  }
}
const condition = (f) => (f[0] === '!' ? `!(${condition(f[1])})` : f[1]);
