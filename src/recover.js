// Prototype of opcode recovery. Input is only what a V8 hook on property loads, stores and calls can see, in order:
//   { t: 'load'|'store', site, obj, key, value, fn }   { t: 'named'|'set', site, obj, name, value }   { t: 'call',
//   site, name, args } { t: 'branch', site, value }   a switch, or one comparison of a chain, on that number
// `site` is a code position, `obj` an object identity, `fn` is true when the value is a function. It never sees source
// text.
const isInt = (v) => Number.isInteger(v) && v >= 0;

const dispatches = (e) => e.t === 'branch' || (e.t === 'load' && e.fn && isInt(e.key)),
  opcode = (e) => (e.t === 'branch' ? e.value : e.key);

// The dispatch: a site that keeps loading functions by, or branching on, a number that was itself just loaded from an
// array.
export function findDispatch(events) {
  const sites = new Map();
  let last = null,
    used = null;
  for (const e of events) {
    if (e.t !== 'load' && e.t !== 'branch') continue;
    if (dispatches(e)) {
      const op = opcode(e);
      let s = sites.get(e.site);
      if (!s) sites.set(e.site, (s = { site: e.site, hits: 0, linked: 0, fetch: new Map(), keys: new Set() }));
      s.hits++;
      s.keys.add(op);
      // Only the first use of a fetched number counts, so the later comparisons of a chain do not look like
      // dispatchers.
      if (last && last !== used && last.value === op) {
        s.linked++;
        s.fetch.set(last.site, (s.fetch.get(last.site) ?? 0) + 1);
        used = last;
      }
    } else if (typeof e.value === 'number' && isInt(e.key)) last = e;
  }
  return [...sites.values()]
    .filter((s) => s.keys.size >= 3 && s.linked / s.hits > 0.95)
    .sort((a, b) => b.hits - a.hits)
    .map((s) => ({
      site: s.site,
      fetch: [...s.fetch].sort((a, b) => b[1] - a[1])[0][0],
      hits: s.hits,
      handlers: s.keys.size,
    }));
}

// Cuts the stream into guest steps. A manual tag is the same { site, fetch } pair, given by the researcher.
// `hidden` says the opcode is worked out from the fetched number, so the two are not equal.
export function guestSteps(events, { site, fetch, hidden }) {
  const steps = [],
    written = new Map();
  let cur = null,
    last = null,
    pending = [];
  for (const e of events) {
    if (e.t === 'load' && e.site === fetch) {
      pending.push(e);
      last = e;
      continue;
    }
    if (e.site === site && dispatches(e) && (hidden ? pending.length : last?.value === opcode(e))) {
      pending.pop(); // The last fetch was this step's opcode; the ones before it were the previous step's operands.
      if (cur) {
        cur.operands.push(...pending.map((p) => p.value));
        cur.fetched.push(...pending.map((p) => p.n));
      }
      if (cur && cur.code === last.obj) cur.next = last.key;
      steps.push(
        (cur = {
          code: last.obj,
          pc: last.key,
          op: opcode(e),
          operands: [],
          fetched: [],
          effects: [],
          next: null,
          fresh: written.get(last.obj)?.has(last.key) ?? false,
        }),
      );
      pending = [];
      continue;
    }
    if (e.t === 'store' && isInt(e.key)) {
      if (!written.has(e.obj)) written.set(e.obj, new Set());
      written.get(e.obj).add(e.key);
    }
    if (cur && e.t !== 'branch') cur.effects.push(e);
  }
  if (cur) {
    cur.operands.push(...pending.map((p) => p.value));
    cur.fetched.push(...pending.map((p) => p.n));
  }
  // A call made in every step belongs to the dispatcher, not to any opcode.
  const sites = steps.map((s) => new Set(s.effects.filter((e) => e.t === 'call').map((e) => e.site)));
  const plumbing = new Set([...(sites[0] ?? [])].filter((x) => sites.every((s) => s.has(x))));
  for (const s of steps) s.effects = s.effects.filter((e) => e.t !== 'call' || !plumbing.has(e.site));
  return steps;
}

const u = (v) => v >>> 0,
  OPS = {
    add: (a, b) => u(a + b),
    xor: (a, b) => u(a ^ b),
    or: (a, b) => u(a | b),
    and: (a, b) => u(a & b),
    mul: (a, b) => u(Math.imul(a, b)),
    sub: (a, b) => u(a - b),
    shl: (a, b) => u(a << b),
    shr: (a, b) => u(a >>> b),
    sar: (a, b) => u(a >> b),
    rotl: (a, b) => u((a << b) | (a >>> (32 - b))),
    rotr: (a, b) => u((a >>> b) | (a << (32 - b))),
    lt: (a, b) => +(a < b),
    le: (a, b) => +(a <= b),
    eq: (a, b) => +(a === b),
    ne: (a, b) => +(a !== b),
  },
  COMMUTES = new Set(['add', 'xor', 'or', 'and', 'mul', 'eq', 'ne']);
const little = (b, i, n) => {
  let v = 0;
  for (let j = 0; j < n; j++) v += b[i + j] * 2 ** (8 * j);
  return v;
};
export function immediates(bytes) {
  const out = {};
  bytes.forEach((_, i) => {
    for (const n of [1, 2, 4]) if (i + n <= bytes.length) out[`imm${8 * n}@${i}`] = little(bytes, i, n);
  });
  return out;
}

export function sample(step) {
  const reads = [],
    stores = [],
    code = [],
    calls = [],
    from = {};
  for (const e of step.effects) {
    if (e.t === 'call') {
      if (e.native !== false) calls.push(e);
    } // The page's own functions show their effects from inside.
    else if (e.obj === step.code && e.t !== 'named') code.push(e);
    else if (e.t === 'store') stores.push(e);
    else if (e.t === 'set')
      continue; // Not explained yet: only array registers are.
    else if (!e.fn && typeof e.value === 'number') {
      let i = reads.findIndex((r) => r.obj === e.obj && r.key === e.key && r.name === e.name);
      if (i < 0) i = reads.push(e) - 1;
      (from[`in${i}`] ??= []).push(e.n);
    }
  }
  const atoms = Object.fromEntries(reads.map((r, i) => [`in${i}`, r.value]));
  Object.assign(atoms, immediates(step.operands));
  return {
    atoms,
    from,
    store: stores.at(-1),
    code,
    calls,
    next: step.next,
    through: step.pc + 1 + step.operands.length,
  };
}
function* hypotheses(atoms) {
  const names = Object.keys(atoms);
  for (const a of names) yield { text: a, op: 'copy', run: (x) => x[a] };
  for (const op of Object.keys(OPS))
    for (const a of names)
      for (const b of names)
        if (a !== b && !(COMMUTES.has(op) && a > b))
          yield { text: `${op}(${a}, ${b})`, op, run: (x) => OPS[op](x[a], x[b]) };
}
// Each effect kind says what it claims about a step; `check` is true, false, or null when the step says nothing about
// it.
function claims(first) {
  const out = [];
  if (first.store)
    for (const h of hypotheses(first.atoms))
      out.push({ ...h, kind: 'write', check: (s) => !!s.store && h.run(s.atoms) === s.store.value });
  for (const a of Object.keys(first.atoms))
    for (const c of Object.keys(first.atoms))
      if (a.startsWith('imm16') && c.startsWith('in'))
        for (const [w, want] of [
          ['if', true],
          ['unless', false],
        ])
          out.push({
            kind: 'jump',
            op: `jump-${w}`,
            text: `jump to ${a} ${w} ${c}`,
            check: (s) => (s.next === null ? null : s.next === ((s.atoms[c] !== 0) === want ? s.atoms[a] : s.through)),
          });
  if (first.code.some((e) => e.t === 'store'))
    for (const op of ['xor', 'add', 'sub'])
      for (const k of Object.keys(first.atoms))
        out.push({
          kind: 'rewrite',
          op: `rewrite-${op}`,
          text: `rewrites its own code: ${op} ${k}`,
          check: (s) => {
            const w = s.code.filter((e) => e.t === 'store');
            return (
              w.length > 0 &&
              w.every((e) => {
                const r = s.code.find((l) => l.t === 'load' && l.key === e.key);
                return r && (OPS[op](r.value, s.atoms[k]) & 255) === e.value;
              })
            );
          },
        });
  if (first.calls.length)
    out.push({
      kind: 'call',
      op: `call-${first.calls[0].name}`,
      text: `calls ${first.calls[0].name}`,
      check: (s) => s.calls[0]?.name === first.calls[0].name,
    });
  return out;
}

// What each opcode does, judged only by the steps seen. Every surviving explanation is kept, so ambiguity stays
// visible.
export function opcodeTable(steps) {
  const groups = new Map(),
    table = new Map();
  for (const s of steps) {
    if (!groups.has(s.op)) groups.set(s.op, []);
    groups.get(s.op).push(sample(s));
  }
  for (const [op, samples] of groups) {
    const all = claims(samples[0]).filter((c) => samples.every((s) => c.check(s) !== false));
    const jumped = samples.some((s) => s.next !== null && s.next !== s.through);
    const kind = jumped ? 'jump' : ['rewrite', 'write', 'call'].find((k) => all.some((c) => c.kind === k));
    table.set(op, {
      samples: samples.length,
      meanings: all.filter((c) => c.kind === kind),
      steps: steps.flatMap((s, i) => (s.op === op ? [i] : [])),
      ends: samples.every((s) => s.next === null),
    });
  }
  return table;
}
// Tries a table on steps it has not seen. `narrowed` means some of an opcode's explanations failed and others held.
export function check(table, steps) {
  const out = { passed: 0, narrowed: 0, refuted: 0, unexplained: 0 };
  for (const s of steps) {
    const m = table.get(s.op)?.meanings ?? [],
      x = sample(s);
    const held = m.filter((c) => c.check(x) !== false).length;
    out[!m.length ? 'unexplained' : held === m.length ? 'passed' : held ? 'narrowed' : 'refuted']++;
  }
  return out;
}
