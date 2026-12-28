// From the formulas of a VM (src/explain.js) to its program: a listing of its instructions, and code that a person
// can read.
// The code is JavaScript and runs, which is how the tests prove it.
import { condition, endsOf, gatherArguments, inOrder, isNum, join, num, Places, shorten } from './flow.js';
import { change, evaluate, same, text, UNKNOWN, walk } from './formula.js';
import { addressLists, blockOf, functionsOf, instructionsOf } from './instructions.js';
import { Ref } from './shadow.js';
import { structure } from './structure.js';

const str = JSON.stringify;

// Blocks with statements and an end, from the ways of an instruction: one, and one more for each side that does
// something of its own.
function asBlocks(b, helper, places) {
  if (b.unexplained) return [unexplainedBlock(b, helper)];
  // A call that may throw comes first, and what follows asks whether it did.
  const before = [];
  let ways = b.ways;
  const threw = ways.find((w) => w.conditions.some(([f]) => f[0] === 'threw'));
  if (threw) {
    const flag = helper();
    const names = threw.calls.map(() => helper());
    threw.calls.forEach((f, n) =>
      before.push({ to: names[n], f, kept: true, flag: n === names.length - 1 ? flag : null }),
    );
    ways = ways.map((w) => ({
      ...w,
      names,
      conditions: w.conditions.map(([f, answer]) => [f[0] === 'threw' ? flag : f, answer]),
      calls: w.calls.slice(names.length),
    }));
  }
  const side = (w) => {
    const done = w.names ?? [];
    const names = [...done, ...w.calls.map(() => helper())];
    const named = (f) => change(f, (g) => (g[0] === 'result' ? (names[g[1]] ?? g) : g));
    const calls = w.calls.map((f, n) => ({ to: names[done.length + n], f: named(f), kept: true }));
    const written = w.effects.map((e) => ({ to: named(e.to), f: named(e.f) }));
    const effects = inOrder(written, helper, places);
    const { call, ...asked } = w.end;
    // Where it goes and what it gives was worked out before the effects, so what they change is kept aside.
    const early = [];
    const keep = (f) => {
      if (!effects.some((e) => places.mentions(f, e.to))) return f;
      const known = early.find((s) => same(s.f, f));
      if (known) return known.to;
      early.push({ to: helper(), f });
      return early.at(-1).to;
    };
    const kept = (e) => {
      if (e.test) return { test: [e.test[0], keep(e.test[1]), e.test[2]], yes: kept(e.yes), no: kept(e.no) };
      return e.returns ? { returns: e.isLeft ? e.returns : keep(named(e.returns)) } : e;
    };
    const end = kept(asked);
    const body = [...calls, ...early, ...effects];
    if (call !== undefined) body.push({ to: ['unused'], f: ['run', call], fn: call, kept: true });
    return { ...end, body };
  };
  const build = (ways) => {
    if (!ways.length) return { stop: `never went another way at ${b.pc}` };
    // The one that asks most is the most special.
    const [first] = [...ways].sort((x, y) => y.conditions.length - x.conditions.length);
    if (!first.conditions.length) return side(first);
    const [[test]] = first.conditions;
    const key = str(test);
    const without = (w) => ({ ...w, conditions: w.conditions.filter(([f]) => str(f) !== key) });
    const has = (w, a) => w.conditions.every(([f, x]) => str(f) !== key || x === a);
    const yes = build(ways.filter((w) => has(w, true)).map(without));
    const no = build(ways.filter((w) => has(w, false)).map(without));
    return choice(test, yes, no);
  };
  const end = build(ways);
  if (before.length) end.body = [...before, ...(end.body ?? [])];
  const blocks = [];
  const block = (id, { body = [], ...rest }) => {
    const at = { id, pc: b.pc, body: body.map((s) => ({ ...s, pc: b.pc })) };
    blocks.push(at);
    const split = (e) => {
      if (e.test) return { test: condition(e.test), yes: split(e.yes), no: split(e.no) };
      if (!e.body?.length) return e;
      const side = `${b.id}/${blocks.length}`;
      block(side, e);
      return { go: side };
    };
    at.end = split(rest);
  };
  block(b.id, end);
  return blocks;
}
// An instruction that is not explained stands in the code by its number and address. What it did to registers and
// memory is not known, so nothing before it may be left out. Where it went next is known from the recording.
function unexplainedBlock({ id, pc, unexplained: { opcode, next } }, helper) {
  const to = helper();
  const f = ['call', 'unexplained', num(undefined), num(opcode), num(pc)];
  const goes = (n) => ({ go: n });
  const end = next
    .slice(1)
    .reduce((no, n) => ({ test: ['===', to, num(Number.parseInt(n, 10))], yes: goes(n), no }), goes(next[0]));
  return {
    id,
    pc,
    body: [{ to: next.length > 1 ? to : ['unused'], f, kept: true, wild: true, pc }],
    end: next.length ? end : { stop: 'the recording ends here' },
  };
}
// `c ? a : b` instead of two sides, when all they do is give one place another value.
function choice(test, yes, no) {
  const [a, b] = [yes.body ?? [], no.body ?? []];
  if (yes.go !== undefined && yes.go === no.go && a.length === 1 && b.length === 1 && same(a[0].to, b[0].to)) {
    const f =
      a[0].f[1] === 1 && b[0].f[1] === 0 && isNum(a[0].f) && isNum(b[0].f)
        ? ['number', test]
        : ['?', test, a[0].f, b[0].f];
    return { go: yes.go, body: [{ to: a[0].to, f }] };
  }
  return { test, yes, no };
}

// ---- Names and text

const AS = {
  u32: (f) => ['>>>', f, num(0)], i32: (f) => ['|', f, num(0)], u8: (f) => ['&', f, num(255)], u16: (f) => ['&', f, num(65535)],
  i8: (f) => ['>>', ['<<', f, num(24)], num(24)], i16: (f) => ['>>', ['<<', f, num(16)], num(16)], f64: (f) => f,
}; // prettier-ignore
const written = (f) => change(f, (g) => (AS[g[0]] ? AS[g[0]](g[1]) : g));

const formulasOf = (blocks) =>
  blocks.flatMap((b) => {
    const ending = (end) =>
      end.test ? [end.test, ...ending(end.yes), ...ending(end.no)] : end.returns ? [end.returns] : [];
    return [...b.body.flatMap((s) => [s.f, s.to, ...(s.flag ? [s.flag] : [])]), ...ending(b.end)];
  });

// The lists that only the interpreter uses, always at places that are known: its registers, and stacks of a known
// height.
function ownLists(instructions) {
  const own = new Map();
  const see = (f, asList) => {
    const isRoot = (g) => g[0] === 'var' || g[0] === 'object';
    if (isRoot(f) && !asList) own.set(str(f), false); // The list itself goes somewhere
    if (f[0] === 'cell' && isRoot(f[1])) {
      const key = str(f[1]);
      own.set(key, (own.get(key) ?? true) && isNum(f[2]));
    }
    f.slice(1).forEach((a, n) => Array.isArray(a) && see(a, f[0] === 'cell' && n === 0));
  };
  for (const { ways } of instructions) {
    for (const w of ways) {
      [...w.conditions.map(([f]) => f), ...w.calls, ...(w.end.returns ? [w.end.returns] : [])].forEach((f) => see(f));
      for (const e of w.effects) [e.f, e.to].forEach((f, n) => see(f, n === 1 && f[0] === 'var'));
    }
  }
  return new Set([...own].filter(([, only]) => only).map(([key]) => key));
}

// Short names: Map text of a formula -> { name, kind, f }. `kind` is own (r3 is a variable), list, or variable.
function namesFor(formulas, places, program, initial, fixed) {
  const names = new Map();
  const taken = new Set();
  const call = (wish) => {
    let name = wish;
    for (let n = 2; taken.has(name); n++) name = `${wish}${n}`;
    taken.add(name);
    return name;
  };
  const stacks = new Set(fixed.filter((p) => p[0] === 'cell').map((p) => str(p[1])));
  const holders = new Map();
  for (const g of formulas.flatMap((f) => [...walk(f)])) if (g[0] === 'cell') holders.set(str(g[1]), g[1]);
  for (const [key, f] of holders) {
    if ((f[0] !== 'var' && f[0] !== 'object') || (/^t\d+$/.test(f[1]) && !places.own.has(key))) continue;
    const v = evaluate(f, initial.at({ program }));
    const isProgram = v === program || (v instanceof Ref && program instanceof Ref && v.id === program.id);
    const own = places.own.has(key);
    const name = own ? call(stacks.has(key) ? 's_' : taken.has('r') ? 'q' : 'r') : call(isProgram ? 'code' : 'mem');
    names.set(key, { name, kind: own ? 'own' : 'list', f });
  }
  for (const g of formulas.flatMap((f) => [...walk(f)])) {
    if (g[0] !== 'var' || names.has(str(g))) continue;
    names.set(str(g), { name: /^t\d+$/.test(g[1]) ? g[1] : call('v'), kind: 'variable', f: g });
  }
  return names;
}

const nameOf = (fn) => `f${String(fn).replace(/\W/g, '_')}`;

// Text of formulas and statements with the names of namesFor().
export function printer(names) {
  const own = {
    variable: (name) => names.get(str(['var', name]))?.name ?? name,
    cell: (g) => {
      const h = names.get(str(g[1]));
      return h?.kind === 'own' && isNum(g[2]) ? `${h.name}${g[2][1]}` : null;
    },
  };
  const show = (f, outer) => text(written(f), own, outer);
  const statement = (s) => {
    if (s.push) return `${show(s.push, 20)}.push(${show(s.f)});`;
    if (s.fn !== undefined) return `${nameOf(s.fn)}();`;
    if (s.to[0] === 'unused' && !s.flag) return `${show(s.f)};`;
    if (s.flag) {
      const does = s.to[0] === 'unused' ? show(s.f) : `${show(s.to)} = ${show(s.f)}`;
      return `try { ${does}; ${show(s.flag)} = false; } catch { ${show(s.flag)} = true; }`;
    }
    const [op, a, b] = written(s.f);
    const short = /^(\+|-|\*|\/|%|\||\^|&|<<|>>>?)$/.test(op) && same(a, s.to);
    if (short)
      return op === '+' && isNum(b) && b[1] < 0 ? `${show(s.to)} -= ${-b[1]};` : `${show(s.to)} ${op}= ${show(b)};`;
    return `${show(s.to)} = ${show(s.f)};`;
  };
  return { show, statement };
}

// `a[a.length] = x; a.length = a.length + 1` is a.push(x).
function pushes(body) {
  const out = [];
  for (const s of body) {
    const last = out.at(-1);
    const length =
      s.to[0] === 'cell' && s.to[2][1] === 'length' && s.f[0] === '+' && same(s.f[1], s.to) && s.f[2][1] === 1;
    if (length && last?.to?.[0] === 'cell' && same(last.to[1], s.to[1]) && same(last.to[2], s.to))
      out[out.length - 1] = { ...last, push: s.to[1] };
    else out.push(s);
  }
  return out;
}

// { code, lines: [{ text, pc }], params: [{ name, value }], listing, missing, functions }
export function decompile(lifted, explained, { run: index = 0 } = {}) {
  const { operands } = explained;
  const { found, initial, entry, pointers, run, visits, fixed: tables } = instructionsOf(lifted, explained, index);
  const nodes = [...found.values()];
  // A stack can only be written as variables if its height is the same each time an instruction runs.
  const isSame = (values) => values.size === 1 && !values.has(UNKNOWN);
  const fixed = pointers.filter((p) => nodes.every((n) => isSame(n.pointers.get(p))));
  const functions = functionsOf(visits, operands);
  const lists = functions ? addressLists(explained) : new Set();
  const assumed = new Set(); // Checks of the interpreter that never failed
  const outputs = [...run.outputs.values()];
  const instructions = nodes.map((n) => blockOf(n, { fixed, operands, functions, lists, tables, assumed, outputs }));
  const places = new Places(ownLists(instructions));
  let helpers = 0;
  const helper = () => ['var', `t${helpers++}`];
  const all = new Map(instructions.flatMap((b) => asBlocks(b, helper, places)).map((b) => [b.id, b]));
  // Addresses that no step reached.
  const goals = [...all.values()].flatMap((b) => endsOf(b.end).map((e) => e.go));
  const missing = [...new Set(goals)].filter((go) => go !== undefined && !all.has(go));
  for (const id of missing) all.set(id, { id, pc: Number(id), body: [], end: { stop: `never ran: ${id}` } });

  const bodies = new Map([['main', reachable(all, entry)]]);
  for (const blocks of bodies.values()) {
    for (const { fn } of blocks.flatMap((b) => b.body))
      if (fn !== undefined && !bodies.has(fn)) bodies.set(fn, reachable(all, fn));
  }
  for (const [id, blocks] of bodies) bodies.set(id, join(blocks, id === 'main' ? entry : id));
  const live = shortest(bodies, places, entry);
  const formulas = [...bodies.values()].flatMap(formulasOf);
  const names = namesFor(formulas, places, run.memory, initial, fixed);
  const { show, statement } = printer(names);

  const lines = [];
  for (const [id, blocks] of [...bodies].reverse()) {
    const isMain = id === 'main';
    for (const b of blocks) b.body = pushes(b.body);
    const tree = structure(blocks, isMain ? entry : id);
    if (!isMain) lines.push({ text: `  const ${nameOf(id)} = () => {`, pc: Number.parseInt(id, 10) });
    write(tree, isMain ? 1 : 2, lines, { show, statement, names: labels(tree) });
    if (isMain) continue;
    if (lines.at(-1).text === '    return;') lines.pop();
    lines.push({ text: '  };' });
  }
  const { params, starts } = beginning(formulas, names, initial, run.memory, live);
  const code = [
    `function vm(${params.map((p) => (p.value instanceof Ref ? p.name : `${p.name} = ${text(num(p.value))}`)).join(', ')}) {`,
    ...(starts.length ? [`  let ${starts.join(', ')};`] : []),
    ...lines.map((l) => l.text),
    '}',
  ].join('\n');
  return {
    code,
    lines,
    params,
    initial,
    names,
    listing: listing(instructions, found, names),
    missing,
    assumed: [...assumed],
    functions: bodies.size - 1,
  };
}

function shortest(bodies, places, entry) {
  let live = shorten(bodies, places, entry);
  while ([...bodies.values()].map((blocks) => gatherArguments(blocks, places)).includes(true))
    live = shorten(bodies, places, entry);
  return live;
}

// Copies of the blocks that can be reached from one of them without calling anything.
function reachable(all, entry) {
  const out = new Map();
  const todo = [entry];
  while (todo.length) {
    const id = todo.pop();
    if (out.has(id)) continue;
    const b = all.get(id);
    out.set(id, { ...b, body: [...b.body], end: structuredClone(b.end) });
    todo.push(...endsOf(b.end).map((e) => e.go).filter((go) => go !== undefined)); // prettier-ignore
  }
  return [...out.values()];
}

// What the program finds when it starts: plain values are written down, objects become parameters.
function beginning(formulas, names, initial, program, live) {
  const params = [];
  const given = [];
  const starts = [];
  const done = new Set();
  const add = (name, f) => {
    if (done.has(name)) return;
    done.add(name);
    const value = evaluate(f, initial.at({ program }));
    if (!live.has(str(f)) || value === UNKNOWN) starts.push(name);
    else if (value instanceof Ref) params.push({ name, value });
    // What it began with came from outside, so it can be another value next time.
    else if (value !== undefined && value !== null) given.push({ name, value });
    else starts.push(`${name} = ${text(num(value))}`);
  };
  for (const g of formulas.flatMap((f) => [...walk(f)])) {
    const h = names.get(str(g[0] === 'cell' ? g[1] : g));
    if (g[0] === 'cell' && h?.kind === 'own') add(`${h.name}${g[2][1]}`, g);
    else if (h?.kind === 'variable') add(h.name, g);
    else if (h?.kind === 'list' && !done.has(h.name)) {
      done.add(h.name);
      params.push({ name: h.name, value: evaluate(h.f, initial.at({ program })) });
    }
  }
  return { params: [...params, ...given], starts: starts.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })) };
}

function labels(tree) {
  const out = new Map();
  const see = (list) => {
    for (const s of list) {
      if (s.label !== undefined && !out.has(s.label)) out.set(s.label, `L${out.size + 1}`);
      for (const inner of [s.yes, s.no, s.loop, s.block, ...(s.cases ?? []).map((c) => c.list)]) if (inner) see(inner);
    }
  };
  see(tree);
  return out;
}

// `inner`: the loop that a plain `break` or `continue` means.
function write(list, depth, out, to, inner = null) {
  const put = (t, pc) => out.push({ text: '  '.repeat(depth) + t, pc });
  const named = (kind, label) => {
    const own = inner && (kind === 'break' ? inner.breaks : inner.continues) === label;
    put(own ? `${kind};` : `${kind} ${to.names.get(label)};`);
  };
  for (const s of list) {
    if (s.plain) put(to.statement(s.plain), s.plain.pc);
    else if (s.returns) put(`return ${to.show(s.returns)};`);
    else if (s.back) put('return;');
    else if (s.stop !== undefined) put(`return stopped(${str(s.stop)});`);
    else if (s.leave !== undefined) named('break', s.leave);
    else if (s.again !== undefined) named('continue', s.again);
    else if (s.choose !== undefined) {
      put(`at = ${str(s.choose)};`);
      put('continue;');
    } else if (s.cases) {
      put(`for (let at = ${str(s.entry)}; ; ) {`);
      put('  switch (at) {');
      for (const c of s.cases) {
        put(`    case ${str(c.id)}:`);
        write(c.list, depth + 3, out, to, null);
      }
      put('  }');
      put('}');
    } else if (s.test) {
      put(`if (${to.show(s.test)}) {`);
      write(s.yes, depth + 1, out, to, inner);
      for (let no = s.no; no.length;) {
        if (no.length === 1 && no[0].test) {
          put(`} else if (${to.show(no[0].test)}) {`);
          write(no[0].yes, depth + 1, out, to, inner);
          no = no[0].no;
        } else {
          put('} else {');
          write(no, depth + 1, out, to, inner);
          no = [];
        }
      }
      put('}');
    } else if (s.loop) {
      const mine = { breaks: s.label, continues: s.label };
      const start = out.length;
      const head = s.until ? 'do {' : `while (${s.while ? to.show(s.while) : 'true'}) {`;
      put(head);
      write(s.loop, depth + 1, out, to, mine);
      put(s.until ? `} while (${to.show(s.until)});` : '}');
      const label = to.names.get(s.label);
      if (out.slice(start).some((l) => new RegExp(`(break|continue) ${label};`).test(l.text)))
        out[start].text = `${'  '.repeat(depth)}${label}: ${head}`;
    } else if (s.block) {
      put(`${to.names.get(s.label)}: {`);
      write(s.block, depth + 1, out, to, inner);
      put('}');
    }
  }
}

// Address, opcode, operands and what it does, one line for each instruction that ran.
function listing(instructions, found, names) {
  const { show, statement } = printer(names);
  const rows = [];
  for (const b of instructions) {
    const n = found.get(b.id);
    const ways = b.ways.map((w) => {
      const when = w.conditions.map(([f, answer]) => show(answer ? f : ['!', f])).join(' && ');
      const does = w.effects.map(statement).join(' ');
      const go = w.end.returns
        ? `return ${show(w.end.returns)}`
        : w.end.go !== undefined
          ? `-> ${w.end.go}`
          : w.end.stop;
      return { when, does, go, ran: w.seen, calls: w.calls.map((f) => show(f)) };
    });
    rows.push({
      id: b.id,
      pc: b.pc,
      at: n.at,
      opcode: n.opcode,
      operands: n.operands,
      count: n.count,
      explained: !b.unexplained,
      goes: b.unexplained?.next,
      ways,
    });
  }
  return rows.sort((a, b) => a.pc - b.pc || (a.id < b.id ? -1 : 1));
}
