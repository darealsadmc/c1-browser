// What the code of a script would have written on ways that a recording did not take. The recording has the bytecodes
// of every function that ran, also of its parts that did not. V8 compiles no others, so those are read in the text of
// the script.
//
// Not seen: writes with a calculated name, `box[k] = 1`, where they did not run, what Object.assign takes out of an
// object that is not written there, and functions that never ran in scripts whose text is missing or very large.
import { outputsOf, row } from './bytecodes.js';
import { isFunction, parse, scopesOf as variablesOf, walk } from './scopes.js';

const REGISTER = /^[ar]\d+$/;
const RANGED = /^(Call(Property|AnyReceiver|UndefinedReceiver|WithSpread|Runtime|JSRuntime|RuntimeForPair)|Construct\w*|InvokeIntrinsic|SuspendGenerator)$/; // prettier-ignore
const FORGETS =
  /^(Lda|Create|Get(Named|Iterator|Super)|Call|Construct|Jump$|JumpConstant$|JumpLoop$|InvokeIntrinsic|PopContext$)/;
const ENDS = /^(Return|Throw|ReThrow|Abort)$/;
const isGoing = (i) => i.name.startsWith('Jump');

const starOf = ({ name, operands }) => {
  const short = /^Star(\d+)$/.exec(name);
  return short ? `r${short[1]}` : name === 'Star' ? operands[0] : null;
};
/** The variables that an instruction writes. */
export function putsOf(i) {
  const star = starOf(i);
  if (star) return [star];
  if (i.name === 'Mov') return [i.operands[1]];
  return i.name === 'ForInStep' ? [i.operands[0]] : outputsOf(i);
}
function readsOf(i) {
  if (starOf(i)) return [];
  if (i.name === 'Mov') return [i.operands[0]];
  const out = outputsOf(i);
  const reads = [];
  i.operands.forEach((operand, n) => {
    if (!REGISTER.test(operand)) return;
    const count = RANGED.test(i.name) && typeof i.operands[n + 1] === 'number' ? i.operands[n + 1] : 1;
    reads.push(...(count > 1 ? row(operand, count) : [operand]));
  });
  return i.name === 'ForInStep' ? reads : reads.filter((r) => !out.includes(r));
}

const kept = new WeakMap(); // Code -> what was found out about it
const about = (code) => {
  if (!kept.has(code)) kept.set(code, { puts: new Map() });
  return kept.get(code);
};

// Where code can be entered by an exception: nothing goes there otherwise. V8 leaves out code that cannot run, so what
// follows a jump and is no target of one is the beginning of a `catch` or `finally`.
function entriesOf({ at }) {
  const targets = new Set();
  for (const i of at.values()) {
    if (isGoing(i)) targets.add(i.operands.at(-1));
    if (i.name.startsWith('Switch')) for (const t of i.operands.slice(1)) targets.add(t);
  }
  const entries = [];
  let last = null;
  let isAfterSwitch = false;
  for (const i of at.values()) {
    if (
      last &&
      !isAfterSwitch &&
      (/^Jump(Constant|Loop)?$/.test(last.name) || ENDS.test(last.name)) &&
      !targets.has(i.offset)
    )
      entries.push({ offset: i.offset, before: last });
    isAfterSwitch = i.name.startsWith('Switch');
    last = i;
  }
  return entries;
}
/**
 * Instruction that begins a `try` -> { end, returns }: where the ways with and without an exception have met again, or
 * that they do not because the function ends. A `finally` hands the exception on, so nothing goes on behind it.
 */
export function triesOf(code) {
  const known = about(code);
  if (known.tries) return known.tries;
  known.tries = new Map();
  const entries = entriesOf(code);
  const open = [];
  for (const i of code.at.values()) {
    if (entries[0]?.offset === i.offset) {
      const { before } = entries.shift();
      const begin = open.pop();
      const goesOn = before.name === 'Jump' || before.name === 'JumpConstant';
      const end = goesOn ? Math.max(before.operands.at(-1), i.next) : (entries[0]?.offset ?? Infinity);
      const behind = [...code.at.values()].filter((x) => x.offset >= i.offset && x.offset < end);
      // Both take the message of the exception away, but a `finally` keeps it, to hand the exception on.
      const ending = behind.find((x) => x.name === 'SetPendingMessage');
      const isEnded = ending && !starOf(code.at.get(ending.next) ?? ending);
      if (begin && isEnded) known.tries.set(begin, { end: goesOn ? end : i.offset, returns: !goesOn });
    }
    if (i.name === 'Mov' && i.operands[0] === '<context>') open.push(i);
  }
  return known.tries;
}

// Variables that are read again from each instruction on before anything is written there: offset -> Set.
function livesOf(code) {
  const known = about(code);
  if (known.lives) return known.lives;
  const list = [...code.at.values()];
  const lives = (known.lives = new Map(list.map((i) => [i.offset, new Set()])));
  // An exception can go to every `catch` behind it.
  const entries = entriesOf(code).map((e) => e.offset);
  for (let isMoving = true; isMoving;) {
    isMoving = false;
    for (let n = list.length - 1; n >= 0; n--) {
      const i = list[n];
      const next = [...entries.filter((e) => e > i.offset)];
      if (!ENDS.test(i.name) && !/^Jump(Constant|Loop)?$/.test(i.name)) next.push(i.next);
      if (isGoing(i)) next.push(i.operands.at(-1));
      if (i.name.startsWith('Switch')) next.push(...i.operands.slice(1).filter((t) => code.at.has(t) && t > i.offset));
      const live = lives.get(i.offset);
      const before = live.size;
      const put = putsOf(i);
      for (const to of next) for (const r of lives.get(to) ?? []) if (!put.includes(r)) live.add(r);
      for (const r of readsOf(i)) live.add(r);
      if (live.size !== before) isMoving = true;
    }
  }
  return lives;
}
/** Variables that some way from `from` to `end` writes and that count behind it. `acc` is what a calculation gave. */
export function writtenBetween(code, from, end) {
  const { puts } = about(code);
  const key = `${from}:${end}`;
  if (puts.has(key)) return puts.get(key);
  const live = livesOf(code).get(end) ?? new Set();
  const found = new Set();
  for (let i = code.at.get(from); i && i.offset < end; i = code.at.get(i.next))
    for (const r of putsOf(i)) if (live.has(r)) found.add(r);
  if (code.at.has(end) && !FORGETS.test(code.at.get(end).name)) found.add('acc');
  puts.set(key, found);
  return found;
}

// The scope that is the current one at each instruction, as "function:instruction that makes it", innermost first.
function scopesOf(codes) {
  const outside = new Map(); // Number of a function -> the scopes around it
  const byStart = new Map([...codes.values()].map((c) => [`${c.script}:${c.start}`, c]));
  const innerOf = (code, n) => byStart.get(`${code.script}:${code.constants[n]?.function}`);
  const scopes = new Map(); // Instruction -> list
  const visit = (code, around) => {
    if (outside.has(code.number)) return;
    outside.set(code.number, around);
    const open = [];
    let made = null;
    for (const i of code.at.values()) {
      if (/^Create\w*Context/.test(i.name)) made = `${code.number}:${i.offset}`;
      if (i.name === 'PushContext') open.push({ register: i.operands[0], scope: made });
      if (i.name === 'PopContext') while (open.length && open.pop().register !== i.operands[0]);
      const now = [...open.map((o) => o.scope).reverse(), ...around];
      if (/ContextSlot/.test(i.name)) scopes.set(i, now);
      const inner = i.name === 'CreateClosure' && innerOf(code, i.operands[0]);
      if (inner) visit(inner, now);
    }
  };
  const isInner = new Set([...codes.values()].flatMap((c) => c.constants.map((_, n) => innerOf(c, n))));
  for (const code of codes.values()) if (!isInner.has(code)) visit(code, []);
  for (const code of codes.values()) visit(code, []);
  return scopes;
}
const isWrite = (name) => name.startsWith('Sta');

const writtenBy = ({ type, left }) => (/^(AssignmentExpression|For(In|Of)Statement)$/.test(type) ? left : null);
const MOST_TEXT = 4e6; // Characters of all scripts together that are parsed
const nameOf = ({ computed, property }) => {
  if (property.type === 'Literal') return String(property.value); // Also `{ 'a b': 1 }`, where nothing is computed
  return computed ? null : property.name;
};
// Names that `Object.assign(box, { a: 1 })` and `Object.defineProperty(box, 'a', …)` write.
function namesGiven({ callee, arguments: [to, ...from] }) {
  const does = callee.type === 'MemberExpression' && nameOf(callee);
  if (does === 'defineProperty' && from[0]?.type === 'Literal') return [String(from[0].value)];
  if (does !== 'assign' || to?.type === 'ObjectExpression') return [];
  const listed = from.filter((x) => x.type === 'ObjectExpression').flatMap((x) => x.properties);
  const names = listed.filter((p) => p.key).map((p) => nameOf({ computed: p.computed, property: p.key }));
  return names.filter((name) => name !== null);
}
/**
 * What the functions write that never ran: { fields: Set of names, globals: Set of names, within: Set of the numbers of
 * functions whose variables they write }. Of built-ins that write, all are taken: where they stand is not known.
 */
export function neverRan(records, codes) {
  if (!silentIn.has(records)) silentIn.set(records, findSilent(records, codes));
  return silentIn.get(records);
}
const silentIn = new WeakMap(); // Records -> the answer, since all scripts are parsed for it
function findSilent(records, codes) {
  const found = { fields: new Set(), globals: new Set(), within: new Set() };
  let left = MOST_TEXT;
  const scripts = new Set([...codes.values()].map((c) => c.script));
  for (const { kind, fields } of records) {
    if (kind !== 'ScriptCompiled' || !fields.source || (left -= fields.source.length) < 0) continue;
    if (fields.script !== undefined && !scripts.has(fields.script)) continue;
    const script = fields.script ?? (scripts.size === 1 ? [...scripts][0] : undefined);
    const byEnd = new Map([...codes.values()].filter((c) => c.script === script && c.start).map((c) => [c.end, c]));
    let ast;
    try {
      ast = parse(fields.source);
    } catch {
      continue; // The text of a function that was made of texts, for one
    }
    const silent = [];
    const isSilent = (node) => silent.some((f) => f.start <= node.start && node.end <= f.end);
    const isMember = (node) => node.type === 'MemberExpression';
    for (const node of walk(ast)) {
      if (isFunction(node) && !byEnd.has(node.end) && !isSilent(node)) silent.push(node);
      if (node.type === 'CallExpression') for (const name of namesGiven(node)) found.fields.add(name);
    }
    for (const f of silent)
      for (const node of walk(f)) {
        const isDeleted = node.type === 'UnaryExpression' && node.operator === 'delete';
        const target = isDeleted || node.type === 'UpdateExpression' ? node.argument : writtenBy(node);
        for (const x of target ? walk(target) : []) if (isMember(x) && nameOf(x) !== null) found.fields.add(nameOf(x));
      }
    const { variables } = variablesOf(ast);
    for (const { name, scope, writes } of variables) {
      const { node } = scope.body;
      if (isSilent(node) || !writes.some(isSilent)) continue;
      if (node.type === 'Program') found.globals.add(name);
      else if (byEnd.has(node.end)) found.within.add(byEnd.get(node.end).number);
    }
  }
  return found;
}

/**
 * All places of the code that write a field by its name, or a variable that functions share: { fields: Map name ->
 * [instruction], variables: Map instruction that reads or writes one -> { writers: [instruction] } }.
 * `silent` is what neverRan() found: a writer without an instruction, which never runs.
 */
export function writersIn(codes, silent) {
  const fields = new Map([...silent.fields].map((name) => [name, [null]]));
  const add = (map, key, i) => map.set(key, [...(map.get(key) ?? []), i]);
  const variables = new Map();
  const slots = new Map();
  const scopes = scopesOf(codes);
  const place = (key, i, isOther) => {
    if (!slots.has(key)) slots.set(key, { writers: [] });
    if (isOther && !slots.get(key).writers.includes(null)) slots.get(key).writers.push(null);
    variables.set(i, slots.get(key));
    if (isWrite(i.name)) slots.get(key).writers.push(i);
  };
  for (const { at, constants } of codes.values()) {
    let last = null;
    for (const i of at.values()) {
      const { name, operands: o } = i;
      if (name === 'SetNamedProperty') add(fields, constants[o[1]], i);
      if (name.startsWith('DeleteProperty') && last?.name === 'LdaConstant')
        add(fields, constants[last.operands[0]], i);
      if (/^(Sta|Lda)Global/.test(name)) place(`global.${constants[o[0]]}`, i, silent.globals.has(constants[o[0]]));
      else if (scopes.has(i) && !name.includes('Lookup')) {
        const isCurrent = name.includes('Current');
        const scope = isCurrent ? scopes.get(i)[0] : scopes.get(i)[o[2]];
        // V8 reads what nobody writes a second time with another instruction.
        const isOther =
          name.startsWith('Lda') && !name.includes('Immutable') && silent.within.has(Number(scope?.split(':')[0]));
        // Only one that is found from the current scope is known.
        if (scope && (isCurrent || o[0] === '<context>')) place(`${scope}.${isCurrent ? o[0] : o[1]}`, i, isOther);
      }
      last = i;
    }
  }
  return { fields, variables };
}
