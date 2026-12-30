// Is this code running a VM? Judged by what it did, never by how the source looks. Every verdict carries its reasons.
//
//   vm         numbers in an array are run as a program: they stay the same when the input changes, take different
//              paths from the same place, and pass values to each other through shared storage
//   possible   some of that was seen but not enough. One run alone never gives more than this
//   states     a state machine: the choice comes from a stored state, not from a list of instructions
//   list       a fixed list run straight through: flattened code, or simply a list of functions
//   parser     the numbers are input data being decoded, not a program
import { findDispatch, guestSteps } from './recover.js';

const key = (e) => `${e.obj}:${e.key ?? e.name}`;

export function signs(steps) {
  const places = new Map(),
    sites = new Set(),
    writer = new Map(),
    follows = new Map(),
    code = new Map();
  let jumps = 0,
    back = 0,
    shared = 0;
  for (const [i, s] of steps.entries()) {
    if (!places.has(s.op)) places.set(s.op, new Set());
    places.get(s.op).add(s.pc);
    sites.add(`${s.code}:${s.pc}`); // By position only: a list rebuilt on every call is still one list.
    const next = steps[i + 1];
    if (next && next.code === s.code) {
      if (next.pc !== s.pc + 1 + s.operands.length) jumps++;
      if (next.pc <= s.pc) back++;
      if (!follows.has(s.pc)) follows.set(s.pc, new Map());
      const f = follows.get(s.pc);
      f.set(next.pc, (f.get(next.pc) ?? 0) + 1);
    }
    // A value one opcode stored and a different one picked up: registers or a stack, whatever they are called.
    let used = false;
    for (const e of s.effects) {
      if (!code.has(e.site)) code.set(e.site, new Set());
      code.get(e.site).add(s.op);
      if (e.obj === undefined || e.obj === s.code) continue;
      if (e.t === 'store' || e.t === 'set') writer.set(key(e), s.op);
      else if (writer.has(key(e)) && writer.get(key(e)) !== s.op) used = true;
    }
    if (used) shared++;
  }
  // Opcodes with code that only they run
  const own = new Set([...code.values()].filter((o) => o.size === 1).flatMap((o) => [...o])).size;
  // A program goes the usual way from nearly every position. Lookups in a table go anywhere.
  let came = 0,
    usual = 0;
  for (const f of follows.values()) {
    const n = [...f.values()],
      all = n.reduce((x, y) => x + y);
    if (all > 1) {
      came += all;
      usual += Math.max(...n);
    }
  }
  return {
    steps: steps.length,
    path: came ? usual / came : null,
    own,
    opcodes: places.size,
    positions: sites.size,
    reused: [...places.values()].filter((p) => p.size > 1).length,
    branches: [...follows.values()].filter((f) => f.size > 1).length,
    jumps,
    back,
    shared,
  };
}

// Share of the positions both runs reached that hold the same opcode. A program stays the same when only the input
// changes.
export function sameProgram(a, b) {
  const first = new Map();
  for (const s of a) first.set(s.pc, s.op);
  const both = b.filter((s) => first.has(s.pc));
  return both.length ? both.filter((s) => first.get(s.pc) === s.op).length / both.length : null;
}

// Busy sites that pick many different functions or branches by number, wherever the number came from.
function busy(events) {
  const sites = new Map();
  let before = null;
  for (const e of events) {
    // A small switch is a chain of comparisons of one number; only the first counts.
    const chained = e.t === 'branch' && before?.t === 'branch' && before.value === e.value;
    before = e;
    if (!chained && (e.t === 'branch' || (e.t === 'load' && e.fn && Number.isInteger(e.key)))) {
      const s = sites.get(e.site) ?? { hits: 0, keys: new Set() };
      s.hits++;
      s.keys.add(e.t === 'branch' ? e.value : e.key);
      sites.set(e.site, s);
    }
  }
  return [...sites]
    .filter(([, s]) => s.keys.size >= 6 && s.hits >= 3 * s.keys.size)
    .sort((a, b) => b[1].hits - a[1].hits)
    .map(([site, s]) => ({ site, hits: s.hits, handlers: s.keys.size }));
}

// For a busy site whose number was not simply read from an array: what came just before each choice?
function origin(events, { site, hits }) {
  const fetches = new Map();
  let window = new Map(),
    state = null,
    stated = 0,
    text = false,
    texts = 0;
  for (const e of events) {
    if (e.site === site && (e.t === 'branch' || (e.t === 'load' && e.fn && Number.isInteger(e.key)))) {
      const op = e.t === 'branch' ? e.value : e.key;
      for (const [s, l] of window) {
        const f = fetches.get(s) ?? { seen: 0, clash: 0, at: new Map() },
          place = `${l.obj}:${l.key}`;
        fetches.set(s, f);
        f.seen++;
        if (f.at.has(place) && f.at.get(place) !== op) f.clash++;
        else f.at.set(place, op);
      }
      if (state === op) stated++;
      if (text) texts++;
      window = new Map();
      state = null;
      text = false;
    } else if (e.t === 'load' && !e.fn && typeof e.value === 'number' && Number.isInteger(e.key)) window.set(e.site, e);
    else if (e.t === 'named') state = e.value;
    else if (e.t === 'call' && /^(charCodeAt|codePointAt|charAt|at)$/.test(e.name)) text = true;
  }
  // The fetch: read before nearly every choice, and the same position always led to the same choice, also when it came
  // round again.
  const [fetch] = [...fetches]
    .filter(([, f]) => f.seen > 0.95 * hits && !f.clash && f.at.size >= 3 && f.at.size < f.seen)
    .sort((a, b) => b[1].seen - a[1].seen || b[1].at.size - a[1].at.size);
  return fetch
    ? { fetch: fetch[0], hidden: true }
    : { fetch: null, text: texts > 0.95 * hits, stated: stated > 0.95 * hits };
}

// `events` is one traced replay; `other`, if given, is the same page replayed with a different input.
export function detect(events, other) {
  const tags = findDispatch(events),
    found = [];
  for (const b of busy(events))
    if (!tags.some((t) => t.site === b.site)) {
      const from = origin(events, b);
      if (from.fetch) tags.push({ ...b, ...from });
      else if (from.text)
        found.push({
          ...b,
          fetch: null,
          verdict: 'possible',
          why: [
            `one place chose between ${b.handlers} targets ${b.hits} times, reading text before each choice; the program may be a string`,
          ],
        });
      else if (from.stated)
        found.push({
          ...b,
          fetch: null,
          verdict: 'states',
          why: [`the choice between ${b.handlers} targets came from a stored state, not from a list of instructions`],
        });
      else
        found.push({
          ...b,
          fetch: null,
          verdict: 'possible',
          why: [
            `one place chose between ${b.handlers} targets ${b.hits} times, but where the number came from was not seen`,
          ],
        });
    }
  for (const tag of tags) {
    const steps = guestSteps(events, tag);
    if (!steps.length) continue;
    const s = signs(steps);
    if (s.own < 2) continue; // The same code ran whatever the number was, as in a plain comparison.
    const again = other && guestSteps(other, tag),
      same = again?.length ? sameProgram(steps, again) : null;
    const why = [
      same === null
        ? other
          ? 'with another input it never got here'
          : 'not yet checked with another input'
        : `with another input, ${Math.round(same * 100)}% of the list stayed the same`,
      s.branches
        ? `${s.branches} positions led to different places at different times`
        : 'every position always led to the same next one',
      ...(s.path === null ? [] : [`${Math.round(s.path * 100)}% of the time it went the usual way from there`]),
      s.shared
        ? `${s.shared} of ${s.steps} steps used a value another opcode had stored`
        : 'no step used a value stored by another',
      `${s.own} of ${s.opcodes} opcodes run code of their own`,
      `${s.reused} appear in more than one position`,
      ...(tag.hidden ? ['the opcode is worked out from the number read, not equal to it'] : []),
    ];
    const verdict =
      same !== null && same < 0.9
        ? 'parser'
        : !s.reused && !s.branches
          ? 'list'
          : same !== null && s.branches && s.shared && s.own >= s.opcodes / 2 && s.path >= 0.75
            ? 'vm'
            : 'possible';
    found.push({ ...tag, verdict, signs: s, same, why });
  }
  const rank = ['vm', 'possible', 'parser', 'states', 'list'];
  return found.sort((a, b) => rank.indexOf(a.verdict) - rank.indexOf(b.verdict) || b.hits - a.hits);
}
